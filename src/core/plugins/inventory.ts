import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { z } from "zod/v4";
import { writeFileAtomic } from "../../config/atomic.js";
import { StapleError } from "../types.js";
import { PluginTree, type PluginFile } from "./archive.js";
import { checkCompatibility } from "./compatibility.js";
import { pluginIdSchema } from "./ids.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { parseManifest, parsePluginJson, type ManifestProblem, type PluginManifest } from "./manifest.js";
import { pluginPaths, type PluginPaths } from "./paths.js";
import { commitPattern, githubSourceSchema, localSourceSchema } from "./source.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const source = z.union([localSourceSchema, githubSourceSchema.extend({
  commit: z.string().regex(commitPattern), releaseId: z.int().positive().optional(),
  assetId: z.int().positive().optional(), archiveSha256: digest,
}).refine(s => (!s.assetId || s.releaseId) && (!commitPattern.test(s.ref) || s.commit === s.ref))]);
const artifact = z.strictObject({ source, digest, installedAt: z.iso.datetime() });
const recordSchema = z.strictObject({ format: z.literal(1), id: pluginIdSchema, active: artifact, previous: artifact.optional(), snapshot: digest.optional() });
export type PluginRecord = z.infer<typeof recordSchema>;
export type InstalledPlugin = PluginRecord & { manifest: PluginManifest; verification: "manifest" | "verified" };
export type PluginInfo = InstalledPlugin | { id: string; problem: string; incompatible?: boolean; manifest?: PluginManifest };

/** Walk from the trusted home, never through a symlink in managed storage. */
export function pluginDirectory(paths: PluginPaths, directory: string, create = false): boolean {
  const parts = relative(paths.root, directory).split(sep).filter(Boolean);
  if (parts.includes("..")) throw new StapleError("validation", "Invalid plugin directory.");
  let path = paths.root;
  for (const part of ["", ...parts]) {
    path = join(path, part);
    if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isDirectory()) throw new StapleError("validation", "Use real directories for plugin storage. Check your Staple home.");
  }
  return true;
}

/** Protect the installed copy after its final rename. Finish with the root so
 * a writer can recognize a publication interrupted before protection completed. */
export function protectPluginTree(root: string): void {
  const stat = lstatSync(root);
  if (stat.isDirectory()) {
    for (const name of readdirSync(root)) protectPluginTree(join(root, name));
    if (process.platform !== "win32" && (stat.mode & 0o7777) !== 0o500) chmodSync(root, 0o500);
  } else if (stat.isFile() && stat.nlink === 1) {
    // Windows implements only the writable bit, through the read-only attribute.
    if (process.platform === "win32" ? stat.mode & 0o200 : (stat.mode & 0o7777) !== 0o400) chmodSync(root, 0o400);
  } else throw new StapleError("validation", "Use regular plugin files only. Remove links and special files.");
}

/** POSIX unlink needs a writable parent. Windows needs writable files.
 * Never chmod through a link, even when cleaning up a damaged installation. */
export function removePluginTree(root: string): void {
  function allowRemoval(path: string) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      if (process.platform !== "win32" && (stat.mode & 0o700) !== 0o700) chmodSync(path, 0o700);
      for (const name of readdirSync(path)) allowRemoval(join(path, name));
    } else if (process.platform === "win32" && stat?.isFile() && stat.nlink === 1 && !(stat.mode & 0o200)) {
      chmodSync(path, 0o600);
    }
  }
  allowRemoval(root);
  rmSync(root, { recursive: true, force: true });
}

export function readPluginTree(root: string, local = false): PluginFile[] {
  const tree = new PluginTree();
  const files: PluginFile[] = [];
  function visit(dir: string, prefix: string) {
    if (!lstatSync(dir).isDirectory()) throw new StapleError("validation", "Use a real directory for plugin files.");
    for (const name of readdirSync(dir)) {
      if (local && (name === ".git" || name === "node_modules")) continue;
      const path = prefix + name;
      const file = join(dir, name);
      const stat = lstatSync(file);
      if (stat.isDirectory()) {
        tree.add(path, true, 0);
        visit(file, path + "/");
        continue;
      }
      if (!stat.isFile()) throw new StapleError("validation", "Use regular plugin files only. Remove links and special files.");
      tree.add(path, false, stat.size);
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const current = fstatSync(fd);
        const changed = new StapleError("conflict", "Plugin files changed during the read. Try again.");
        if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) throw changed;
        const bytes = Buffer.alloc(stat.size);
        for (let offset = 0; offset < bytes.length;) {
          const count = readSync(fd, bytes, offset, bytes.length - offset, null);
          if (!count) throw changed;
          offset += count;
        }
        if (fstatSync(fd).size !== stat.size) throw changed;
        files.push({ path, bytes });
      } finally { closeSync(fd); }
    }
  }
  visit(root, "");
  return files;
}

/** UTF-8 byte order, then two big-endian uint32 lengths and the exact path and file bytes. */
export function contentDigest(files: PluginFile[]): string {
  const hash = createHash("sha256");
  const sorted = files.map(f => ({ name: Buffer.from(f.path), bytes: f.bytes })).sort((a, b) => a.name.compare(b.name));
  for (const { name, bytes } of sorted) {
    const lengths = Buffer.alloc(8);
    lengths.writeUInt32BE(name.length);
    lengths.writeUInt32BE(bytes.length, 4);
    hash.update(lengths).update(name).update(bytes);
  }
  return hash.digest("hex");
}

export function hashPluginTree(root: string): string {
  return contentDigest(readPluginTree(root));
}

export function readTreeManifest(files: PluginFile[], source: "local" | "github"): PluginManifest {
  const file = files.find(f => f.path === "staple-plugin.json");
  if (!file) throw new StapleError("validation", "Put staple-plugin.json at the plugin root.");
  const manifest = parseManifest(file.bytes, { source });
  const entry = manifest.entrypoint;
  if (entry.type === "node" && !files.some(f => f.path === entry.path))
    throw new StapleError("validation", "The Node entrypoint is missing. Include it in the plugin package.");
  return manifest;
}

function parseRecord(file: string, id: string): PluginRecord {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > PLUGIN_LIMITS.manifestBytes) throw new StapleError("validation", "Invalid plugin record.");
  const data = parsePluginJson(readFileSync(file, "utf8"));
  if (typeof data === "object" && data && "format" in data && typeof data.format === "number" && data.format > 1)
    throw new StapleError("schema_ahead", "Newer plugin record. Update Staple before using it.");
  const record = recordSchema.parse(data);
  if (record.id !== id) throw new StapleError("validation", "Plugin record name does not match its id.");
  return record;
}

export function readPluginRecord(paths: PluginPaths, id: string): PluginRecord {
  if (!pluginIdSchema.safeParse(id).success || !pluginDirectory(paths, paths.installed))
    throw new StapleError("validation", "Choose an installed plugin. Run staple plugins list.");
  return parseRecord(join(paths.installed, id + ".json"), id);
}

export function writePluginRecord(paths: PluginPaths, input: PluginRecord, beforeRename?: () => void): void {
  const record = recordSchema.parse(input);
  pluginDirectory(paths, paths.installed, true);
  writeFileAtomic(join(paths.installed, record.id + ".json"), JSON.stringify(record) + "\n", {
    mode: 0o600, dirMode: 0o700,
    validate(file) { parseRecord(file, record.id); beforeRename?.(); },
  });
}

/** Under the writer lock only. A broken or future record may still own files. */
export function sweepArtifacts(paths: PluginPaths, onlyId?: string): void {
  let ids: string[];
  try {
    if (!pluginDirectory(paths, paths.artifacts)) return;
    ids = onlyId ? [onlyId] : readdirSync(paths.artifacts);
  } catch { return; }
  for (const id of ids) {
    if (!pluginIdSchema.safeParse(id).success) continue;
    try {
      const root = join(paths.artifacts, id);
      if (!pluginDirectory(paths, root)) continue;
      const file = join(paths.installed, id + ".json");
      if (!pluginDirectory(paths, paths.installed) || !lstatSync(file, { throwIfNoEntry: false })) {
        removePluginTree(root);
        continue;
      }
      const { active, previous } = parseRecord(file, id);
      for (const name of readdirSync(root)) {
        if (!digest.safeParse(name).success) continue;
        const dir = join(root, name);
        if (name !== active.digest && name !== previous?.digest) removePluginTree(dir);
        else if (process.platform !== "win32" && (lstatSync(dir).mode & 0o7777) !== 0o500) protectPluginTree(dir);
      }
    } catch { /* A subsequent writer retries after open files are released. */ }
  }
}

type Inspection = "manifest" | "verify";
export function inspectPlugin(id: string, home?: string, mode: Inspection = "verify"): PluginInfo {
  const paths = pluginPaths(home);
  if (!pluginIdSchema.safeParse(id).success) return { id, problem: "Invalid plugin id. Use publisher.name." };
  const incompatible = (reason: string) => ({ id, incompatible: true, problem: "Incompatible. " + reason });
  function inspected(record: PluginRecord, manifest: PluginManifest, verification: InstalledPlugin["verification"]): PluginInfo {
    const check = checkCompatibility(manifest, { platform: process.platform, nodeVersion: process.versions.node });
    // A validated manifest still describes unavailable providers. The problem
    // discriminant prevents this metadata from authorizing a launch.
    return check.compatible ? { ...record, manifest, verification } : { ...incompatible(check.reasons.join(" ")), manifest };
  }
  const recover = " Run staple plugins remove " + id + ", then add it again from a trusted source.";
  try {
    const file = join(paths.installed, id + ".json");
    if (!pluginDirectory(paths, paths.installed) || !lstatSync(file, { throwIfNoEntry: false }))
      return { id, problem: "Plugin is not installed. Run staple plugins list." };
    const record = parseRecord(file, id);
    const root = join(paths.artifacts, id, record.active.digest);
    if (pluginDirectory(paths, root)) {
      const source = record.active.source.kind;
      if (mode === "manifest") {
        const path = join(root, "staple-plugin.json");
        const stat = lstatSync(path);
        if (stat.isFile() && stat.size <= PLUGIN_LIMITS.manifestBytes) {
          const manifest = parseManifest(readFileSync(path), { source });
          if (manifest.id === id) return inspected(record, manifest, "manifest");
        }
      } else {
        const files = readPluginTree(root);
        if (contentDigest(files) !== record.active.digest) return { id, problem: "Plugin files changed." + recover };
        const manifest = readTreeManifest(files, source);
        if (manifest.id === id) return inspected(record, manifest, "verified");
      }
    }
  } catch (e) {
    if (e instanceof StapleError) {
      if (e.code === "schema_ahead") return incompatible(e.message + recover);
      const problems: ManifestProblem[] = Array.isArray(e.detail?.problems) ? e.detail.problems : [];
      const unsupported = problems.find(p => p.code === "newer_api" || p.code === "newer_manifest" ||
        p.message.startsWith("Unsupported name ") || (p.code === "unknown_key" && p.path.startsWith("$.contributes.")));
      if (unsupported) return incompatible(unsupported.code === "unknown_key"
        ? "Unsupported contribution " + unsupported.path + ". Update Staple." : unsupported.message);
    }
  }
  return { id, problem: "Cannot read this plugin. Check its installed record and artifact." + recover };
}

export function listPluginIds(home?: string): string[] {
  const paths = pluginPaths(home);
  if (!pluginDirectory(paths, paths.installed)) return [];
  return readdirSync(paths.installed).filter(f => f.endsWith(".json")).sort().map(f => f.slice(0, -5));
}

export function listPlugins(home?: string, mode: Inspection = "manifest"): PluginInfo[] {
  return listPluginIds(home).map(id => inspectPlugin(id, home, mode));
}
