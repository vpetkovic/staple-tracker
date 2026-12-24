/**
 * The bundled agent skill on this computer: where each harness has it, whether Staple may
 * write there, and the replacement itself (design/updates.md, "Agent skill discovery and
 * safe updates").
 *
 * Staple writes only to a skill it can prove is its own: unchanged since Staple wrote it
 * (`managed`) or byte-identical to one it released (`adoptable`). A person's edits
 * (`modified`) are replaced only on request, after a backup. Anything reached through a
 * symlink belongs to whatever manages the target and is never written.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { diffLines } from "diff";
import { defaultHome, stapleHome } from "../../config/index.js";
import { withHub } from "../hub-read.js";
import { StapleError } from "../types.js";

export const HARNESSES = ["claude", "codex", "agents"] as const;
export type Harness = (typeof HARNESSES)[number];

export const SKILL_FILENAME = "SKILL.md";
export const SKILL_MARKER_FILENAME = ".staple-skill.json";
export const SKILL_RESTART_REMINDER = "Restart active agent sessions so they load the updated skill.";

const SKILL_NAME = "staple";
/** Staging directories, beside the skill they replace. A crash can leave one; discovery skips them. */
const STAGING_PREFIX = ".staple-skill-";

export type SkillClassification = "managed" | "modified" | "adoptable" | "foreign" | "conflict";
export type SkillAction =
  | "will_update"
  | "will_install"
  | "already_current"
  | "kept_modified"
  | "untouched_foreign"
  | "blocked_conflict";

export interface SkillOptions {
  /** The OS user's home. Given without `env`, no variable of this process is read either. */
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  bundledSkillPath?: string;
  bundledVersion?: string;
  releasedSkillHashes?: readonly string[];
  /** Repository roots to search read-only. Default: the repositories registered in the hub. */
  workspacePaths?: readonly string[];
}

export interface SkillPlanOptions extends SkillOptions {
  /** Which harnesses to act on. Default: all. */
  harnesses?: readonly Harness[];
  /** Also install into a chosen harness that has no Staple skill. */
  install?: boolean;
  /** Replace modified skills after a backup: all of them, or only the skill directories named. */
  replaceModified?: boolean | readonly string[];
}

export interface BundledSkill {
  path: string;
  version: string;
  sha256: string;
}

export interface SkillRoot {
  harness: Harness;
  path: string;
  /** `linked` and `unwritable` roots are never written. */
  state: "ready" | "missing" | "linked" | "unwritable";
}

export interface SkillLocation {
  harness: Harness;
  /** The skill's directory, in the casing found on disk. */
  path: string;
  classification: SkillClassification;
  reason: string;
  /** The Staple version that wrote it, from its marker. */
  version: string | null;
  sha256: string;
  /** Whether it is the bundled skill, byte for byte. */
  current: boolean;
}

export interface RepoLocalSkill {
  workspace: string;
  harness: Harness;
  path: string;
  sha256: string;
  current: boolean;
  readOnly: true;
}

export interface SkillDiscovery {
  bundled: BundledSkill;
  roots: SkillRoot[];
  skills: SkillLocation[];
  repoLocal: RepoLocalSkill[];
}

export interface SkillPlanItem {
  action: SkillAction;
  harness: Harness;
  path: string;
  /** Null where there is no Staple skill yet. */
  classification: SkillClassification | null;
  reason: string;
  sha256: string | null;
  /** Whether applying this item first copies the current SKILL.md to a backup. */
  backup: boolean;
}

export interface SkillPlan {
  bundled: BundledSkill;
  items: SkillPlanItem[];
}

export interface SkillApplyResult extends SkillPlanItem {
  outcome: "installed" | "updated" | "unchanged" | "failed";
  backupPath: string | null;
  error: string | null;
}

export interface SkillApplyReport {
  bundled: BundledSkill;
  results: SkillApplyResult[];
  reminder: string;
}

export interface SkillDiffLine {
  kind: "same" | "add" | "remove";
  /** Line number in the installed skill; null for an added line. */
  oldNo: number | null;
  /** Line number in the bundled skill; null for a removed line. */
  newNo: number | null;
  text: string;
}

export interface SkillDiff {
  path: string;
  identical: boolean;
  added: number;
  removed: number;
  lines: SkillDiffLine[];
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/**
 * Every path from just below `home` down to `path`, `path` included. For a path outside the
 * home it starts below their deepest common ancestor, so a link the OS puts above both
 * (`/var` on macOS) does not count as one of the person's.
 */
function segmentsBelow(home: string, path: string): string[] {
  const contains = (dir: string): boolean => {
    const rel = relative(dir, path);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  let anchor = home;
  while (!contains(anchor) && dirname(anchor) !== anchor) anchor = dirname(anchor);
  if (!contains(anchor)) anchor = parse(path).root; // another Windows drive
  if (anchor === path) return [path];
  let current = anchor;
  return relative(anchor, path).split(sep).map((name) => (current = join(current, name)));
}

function isWritable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the bundled skill

/** The package this code runs from: `chunks/` or the bundle itself when published, `src/core/updates/` in a checkout. */
function packageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = [here, resolve(here, ".."), resolve(here, "../../..")].find((dir) =>
    existsSync(join(dir, "skills", SKILL_NAME, SKILL_FILENAME)),
  );
  if (root === undefined) throw new StapleError("not_found", "This Staple package does not include its agent skill. Reinstall Staple.");
  return root;
}

interface Bundle extends BundledSkill {
  content: Buffer;
  released: ReadonlySet<string>;
}

function loadBundle(options: SkillOptions): Bundle {
  const root = packageRoot();
  const path = options.bundledSkillPath ?? join(root, "skills", SKILL_NAME, SKILL_FILENAME);
  const content = readFileSync(path);
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version: string;
    staple?: { release?: { derived?: { releasedSkillHashes?: string[] } } };
  };
  const released =
    options.releasedSkillHashes ??
    manifest.staple?.release?.derived?.releasedSkillHashes ??
    // A checkout has no build stamp; the snapshots the build derives it from are beside it.
    Object.values(
      JSON.parse(readFileSync(join(root, "release-notes", "history.json"), "utf8")) as Record<string, { skillSha256: string }>,
    ).map((snapshot) => snapshot.skillSha256);
  const hash = sha256(content);
  return { path, version: options.bundledVersion ?? manifest.version, sha256: hash, content, released: new Set([...released, hash]) };
}

const publicBundle = ({ path, version, sha256 }: Bundle): BundledSkill => ({ path, version, sha256 });

// ---------------------------------------------------------------- discovery

const userHome = (options: SkillOptions): string => resolve(options.homeDir ?? dirname(defaultHome()));

function harnessRoots(options: SkillOptions): Array<{ harness: Harness; path: string }> {
  const home = userHome(options);
  const env = options.env ?? (options.homeDir === undefined ? process.env : {});
  return [
    { harness: "claude", path: resolve(env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude"), "skills") },
    { harness: "codex", path: resolve(env.CODEX_HOME?.trim() || join(home, ".codex"), "skills") },
    { harness: "agents", path: join(home, ".agents", "skills") },
  ];
}

/** Every directory on the way counts: writing under a linked `~/.claude` writes through the link. */
function rootState(root: string, home: string): SkillRoot["state"] {
  for (const segment of segmentsBelow(home, root)) {
    const stat = lstatSync(segment, { throwIfNoEntry: false });
    if (stat === undefined) return isWritable(dirname(segment)) ? "missing" : "unwritable";
    if (stat.isSymbolicLink()) return "linked";
    if (!stat.isDirectory()) return "unwritable";
  }
  return isWritable(root) ? "ready" : "unwritable";
}

function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** Whether the YAML frontmatter names this skill. Only a top-level `name` scalar matters. */
function declaresStaple(content: string): boolean {
  const frontmatter = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)?.[1];
  const value = frontmatter && /^name[ \t]*:[ \t]*(.*)$/m.exec(frontmatter)?.[1];
  if (!value) return false;
  const name = /^(["'])(.*?)\1/.exec(value.trim())?.[2] ?? value.replace(/(^|\s)#.*$/, "");
  return name.trim().toLowerCase() === SKILL_NAME;
}

/** Every Staple skill directly under `root`, whatever its directory is called. Links are followed to read, never to write. */
function findSkills(root: string): Array<{ path: string; content: Buffer }> {
  const found: Array<{ path: string; content: Buffer }> = [];
  for (const name of entriesOf(root)) {
    if (name.startsWith(STAGING_PREFIX)) continue;
    const path = join(root, name);
    try {
      const file = join(path, SKILL_FILENAME);
      if (!statSync(file).isFile()) continue;
      const content = readFileSync(file);
      if (declaresStaple(content.toString("utf8"))) found.push({ path, content });
    } catch {
      // Not a skill directory, a dangling link, or not readable: nothing here can be identified.
    }
  }
  return found;
}

interface Marker {
  version: string | null;
  /** Null when the marker records no usable hash, so the skill reads as modified and is kept. */
  sha256: string | null;
}

function readMarker(path: string): Marker {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; sha256?: unknown } | null;
    return {
      version: typeof parsed?.version === "string" ? parsed.version : null,
      sha256: typeof parsed?.sha256 === "string" ? parsed.sha256 : null,
    };
  } catch {
    return { version: null, sha256: null };
  }
}

function classify(
  root: SkillRoot,
  path: string,
  hash: string,
  released: ReadonlySet<string>,
): Pick<SkillLocation, "classification" | "reason" | "version"> {
  const file = join(path, SKILL_FILENAME);
  const markerPath = join(path, SKILL_MARKER_FILENAME);
  const markerStat = lstatSync(markerPath, { throwIfNoEntry: false });
  const foreign = (reason: string) => ({ classification: "foreign" as const, reason, version: null });

  if (root.state === "linked" || isLink(path) || isLink(file) || markerStat?.isSymbolicLink()) {
    return foreign("reached through a symlink, so it is managed elsewhere");
  }
  if (root.state !== "ready" || !isWritable(path) || !isWritable(file) || (markerStat && !markerStat.isFile())) {
    return foreign("not writable");
  }
  if (markerStat) {
    const marker = readMarker(markerPath);
    return marker.sha256 === hash
      ? { classification: "managed", reason: "installed by Staple", version: marker.version }
      : { classification: "modified", reason: "changed since Staple installed it", version: marker.version };
  }
  return released.has(hash)
    ? { classification: "adoptable", reason: "an unchanged copy of a released Staple skill", version: null }
    : foreign("not a skill Staple released");
}

function scanRoot(harness: Harness, path: string, home: string, bundle: Bundle): { root: SkillRoot; skills: SkillLocation[] } {
  const root: SkillRoot = { harness, path, state: rootState(path, home) };
  const found = findSkills(path);
  const skills = found.map((skill): SkillLocation => {
    const hash = sha256(skill.content);
    const own = classify(root, skill.path, hash, bundle.released);
    return {
      harness,
      path: skill.path,
      ...own,
      ...(found.length > 1 && {
        classification: "conflict" as const,
        reason: `${found.length} Staple skills in ${path}; keep one and remove the others`,
      }),
      sha256: hash,
      current: hash === bundle.sha256,
    };
  });
  return { root, skills };
}

function registeredWorkspacePaths(): string[] {
  return withHub(stapleHome(), [], (hub) =>
    (hub.prepare("SELECT path FROM workspaces WHERE kind = 'repo' ORDER BY slug").all() as Array<{ path: string }>)
      .map((row) => row.path)
      .filter((path) => isAbsolute(path))
      // <repository>/.staple/staple.db
      .map((path) => dirname(dirname(path))),
  );
}

function findRepoLocal(options: SkillOptions, bundle: Bundle): RepoLocalSkill[] {
  const globalRoots = new Set(harnessRoots(options).map((root) => root.path));
  const workspaces = new Set((options.workspacePaths ?? registeredWorkspacePaths()).map((path) => resolve(path)));
  return [...workspaces].flatMap((workspace) =>
    HARNESSES.flatMap((harness) => {
      const root = join(workspace, `.${harness}`, "skills");
      // A workspace at the home folder: these are the global roots, already listed.
      if (globalRoots.has(root)) return [];
      return findSkills(root).map(({ path, content }): RepoLocalSkill => {
        const hash = sha256(content);
        return { workspace, harness, path, sha256: hash, current: hash === bundle.sha256, readOnly: true };
      });
    }),
  );
}

/** Every Staple skill on this computer. Writes nothing. */
export function discoverSkills(options: SkillOptions = {}): SkillDiscovery {
  const bundle = loadBundle(options);
  const scans = harnessRoots(options).map(({ harness, path }) => scanRoot(harness, path, userHome(options), bundle));
  return {
    bundled: publicBundle(bundle),
    roots: scans.map((scan) => scan.root),
    skills: scans.flatMap((scan) => scan.skills),
    repoLocal: findRepoLocal(options, bundle),
  };
}

// ---------------------------------------------------------------- plan

function planExisting(skill: SkillLocation, replaceModified: SkillPlanOptions["replaceModified"]): SkillPlanItem {
  const { harness, path, classification, reason, sha256 } = skill;
  const item = (action: SkillAction, backup = false): SkillPlanItem => ({ action, harness, path, classification, reason, sha256, backup });
  switch (classification) {
    case "conflict":
      return item("blocked_conflict");
    case "foreign":
      return item("untouched_foreign");
    case "modified": {
      const replace = Array.isArray(replaceModified)
        ? replaceModified.some((chosen) => resolve(chosen) === path)
        : replaceModified === true;
      return replace ? item("will_update", true) : item("kept_modified");
    }
    case "managed":
      return item(skill.current ? "already_current" : "will_update");
    case "adoptable":
      // Even with current content there is a marker to write.
      return item("will_update");
  }
}

function planInstall(root: SkillRoot): SkillPlanItem {
  // The same name in any casing is the same directory on a case-insensitive filesystem.
  const occupant = entriesOf(root.path).find((name) => name.toLowerCase() === SKILL_NAME);
  const blocked =
    root.state === "linked"
      ? "the skills directory is reached through a symlink"
      : root.state === "unwritable"
        ? "the skills directory is not writable"
        : occupant !== undefined
          ? "something that is not a Staple skill is already here"
          : null;
  return {
    action: blocked === null ? "will_install" : "untouched_foreign",
    harness: root.harness,
    path: join(root.path, occupant ?? SKILL_NAME),
    classification: blocked === null ? null : "foreign",
    reason: blocked ?? "no Staple skill here yet",
    sha256: null,
    backup: false,
  };
}

function plan(options: SkillPlanOptions, bundle: Bundle): SkillPlanItem[] {
  const chosen = options.harnesses ?? HARNESSES;
  const seen = new Set<string>();
  return harnessRoots(options)
    .filter(({ harness }) => chosen.includes(harness))
    // Two harnesses can be configured to share a directory; it is one place to write.
    .filter(({ path }) => !seen.has(path) && seen.add(path))
    .flatMap(({ harness, path }) => {
      const { root, skills } = scanRoot(harness, path, userHome(options), bundle);
      if (skills.length > 0) return skills.map((skill) => planExisting(skill, options.replaceModified));
      return options.install ? [planInstall(root)] : [];
    });
}

/** What `applySkillUpdates` would do with the same options. Writes nothing. */
export function planSkillUpdates(options: SkillPlanOptions & { targetSha256?: string } = {}): SkillPlan {
  const local = loadBundle(options);
  const bundle = options.targetSha256 ? { ...local, sha256: options.targetSha256 } : local;
  return { bundled: publicBundle(bundle), items: plan(options, bundle) };
}

// ---------------------------------------------------------------- apply

/** A complete skill directory beside `root`'s others, ready to be renamed into place. */
function stage(root: string, bundle: Bundle, installedAt: string, mode?: number): string {
  const dir = join(root, `${STAGING_PREFIX}${randomBytes(6).toString("hex")}`);
  mkdirSync(dir);
  try {
    writeFileSync(join(dir, SKILL_FILENAME), bundle.content, { flag: "wx", mode, flush: true });
    const marker = { schemaVersion: 1, version: bundle.version, sha256: bundle.sha256, installedAt, managedBy: "staple" };
    writeFileSync(join(dir, SKILL_MARKER_FILENAME), `${JSON.stringify(marker, null, 2)}\n`, { flag: "wx", flush: true });
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

const changedMeanwhile = (path: string, what: string): StapleError =>
  new StapleError("conflict", `${path} ${what} while Staple was updating it, so the update stopped. Run the command again.`);

function assertNoLinks(path: string, home: string): void {
  const link = segmentsBelow(home, path).find(isLink);
  if (link !== undefined) throw changedMeanwhile(link, "became a symlink");
}

/** The SKILL.md the plan was made for, or a refusal when it is no longer that file. */
function readPlanned(file: string, expected: string): { content: Buffer; mode: number } {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw changedMeanwhile(file, "stopped being a regular file");
  const content = readFileSync(file);
  if (sha256(content) !== expected) throw changedMeanwhile(file, "changed");
  return { content, mode: stat.mode & 0o777 };
}

/** Copy the skill's current SKILL.md beside it under a name nothing else has. */
function backUp(file: string, expected: string, installedAt: string): string {
  const { content, mode } = readPlanned(file, expected);
  const base = `${file}.bak-${installedAt.replace(/[:.]/g, "-")}`;
  for (let attempt = 0; ; attempt += 1) {
    const backup = attempt === 0 ? base : `${base}-${attempt}`;
    try {
      writeFileSync(backup, content, { flag: "wx", mode, flush: true });
      return backup;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/**
 * The plan is a moment old by the time anything is written, so every write is preceded by a
 * fresh check that the location is still the one that was planned.
 */
function applyItem(item: SkillPlanItem, home: string, bundle: Bundle, installedAt: string): SkillApplyResult {
  const result: SkillApplyResult = { ...item, outcome: "unchanged", backupPath: null, error: null };
  if (item.action !== "will_install" && item.action !== "will_update") return result;

  const root = dirname(item.path);
  const file = join(item.path, SKILL_FILENAME);
  const marker = join(item.path, SKILL_MARKER_FILENAME);
  let staged: string | null = null;
  try {
    if (item.action === "will_install") {
      const verify = (): void => {
        assertNoLinks(item.path, home);
        // Any casing: a second directory beside it would be a conflict.
        const occupant = entriesOf(root).find((name) => name.toLowerCase() === SKILL_NAME);
        if (occupant !== undefined) throw changedMeanwhile(join(root, occupant), "appeared");
      };
      verify();
      mkdirSync(root, { recursive: true });
      verify();
      staged = stage(root, bundle, installedAt);
      verify();
      renameSync(staged, item.path);
      return { ...result, outcome: "installed" };
    }

    const verify = (): number => {
      assertNoLinks(file, home);
      assertNoLinks(marker, home);
      return readPlanned(file, item.sha256!).mode;
    };
    staged = stage(root, bundle, installedAt, verify());
    if (item.backup) {
      verify();
      result.backupPath = backUp(file, item.sha256!, installedAt);
    }
    verify();
    // File by file, so the directory keeps its name and everything else in it. SKILL.md goes
    // first: stopping between the two leaves a skill that is kept, not a marker that lies.
    renameSync(join(staged, SKILL_FILENAME), file);
    assertNoLinks(marker, home);
    renameSync(join(staged, SKILL_MARKER_FILENAME), marker);
    return { ...result, outcome: "updated" };
  } catch (error) {
    return { ...result, outcome: "failed", error: (error as Error).message };
  } finally {
    if (staged !== null) rmSync(staged, { recursive: true, force: true });
  }
}

/** Plan and carry it out. One location failing does not stop the others; its result says why. */
export function applySkillUpdates(options: SkillPlanOptions = {}): SkillApplyReport {
  const bundle = loadBundle(options);
  const installedAt = new Date().toISOString();
  return {
    bundled: publicBundle(bundle),
    results: plan(options, bundle).map((item) => applyItem(item, userHome(options), bundle, installedAt)),
    reminder: SKILL_RESTART_REMINDER,
  };
}

// ---------------------------------------------------------------- diff

/** The installed skill (its directory or its SKILL.md) against the bundled one. Writes nothing. */
export function diffSkill(targetPath: string, bundledSkillContent: string): SkillDiff {
  const path = statSync(targetPath).isDirectory() ? join(targetPath, SKILL_FILENAME) : targetPath;
  const installed = readFileSync(path, "utf8");
  const diff: SkillDiff = { path, identical: installed === bundledSkillContent, added: 0, removed: 0, lines: [] };
  let oldNo = 0;
  let newNo = 0;
  for (const part of diffLines(installed, bundledSkillContent)) {
    const kind = part.added ? "add" : part.removed ? "remove" : "same";
    for (const text of part.value.replace(/\n$/, "").split("\n")) {
      if (kind !== "add") oldNo += 1;
      if (kind !== "remove") newNo += 1;
      if (kind === "add") diff.added += 1;
      if (kind === "remove") diff.removed += 1;
      diff.lines.push({ kind, oldNo: kind === "add" ? null : oldNo, newNo: kind === "remove" ? null : newNo, text });
    }
  }
  return diff;
}
