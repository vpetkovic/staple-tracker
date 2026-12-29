import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { writeFileAtomic } from "../../config/atomic.js";
import { acquireFileLock, waitForFileLock } from "../file-lock.js";
import { StapleError } from "../types.js";
import { pluginDirectory, protectPluginTree, readPluginRecord, writePluginRecord, type PluginRecord } from "./inventory.js";
import { pluginIdSchema } from "./ids.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { parsePluginJson } from "./manifest.js";
import type { PluginPaths } from "./paths.js";
import { assertWorkspaceKey } from "./workspace-key.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const connection = /^plugin\.[a-f0-9]{64}\.json$/;
const entry = z.strictObject({ kind: z.enum(["activation", "state", "connection"]), key: z.string(), text: z.string() });
export type LocalFile = z.infer<typeof entry>;
const snapshot = z.strictObject({ format: z.literal(1), id: z.string(), digest, files: z.array(entry) });
const journal = z.strictObject({ from: digest, to: digest, backup: digest });
const privateFile = { mode: 0o600, dirMode: 0o700 };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const invalid = () => new StapleError("validation", "Cannot verify the plugin snapshot. Check your Staple home before retrying.");

function read(path: string, limit = PLUGIN_LIMITS.messageBytes + 128) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) throw invalid();
  return readFileSync(path, "utf8");
}

// Snapshots never supply paths. Reconstruct each allowed target from its owner.
function target(paths: PluginPaths, id: string, { kind, key, text }: LocalFile) {
  if (kind === "connection") {
    if (!connection.test(key) || (parsePluginJson(text) as { pluginId: string }).pluginId !== id) throw invalid();
    return join(paths.connections, key);
  }
  if (kind === "activation" && key === "machine") return join(paths.machine, id + ".json");
  assertWorkspaceKey(key);
  return join(kind === "state" ? paths.state : paths.workspaces, key, id + ".json");
}

export function localFiles(paths: PluginPaths, id: string, activationOnly = false): LocalFile[] {
  const files: LocalFile[] = [];
  function collect(kind: "activation" | "state", key: string) {
    const path = target(paths, id, { kind, key, text: "" });
    if (pluginDirectory(paths, dirname(path)) && lstatSync(path, { throwIfNoEntry: false }))
      files.push({ kind, key, text: read(path) });
  }
  collect("activation", "machine");
  for (const kind of ["activation", "state"] as const) {
    if (activationOnly && kind === "state") break;
    const root = kind === "activation" ? paths.workspaces : paths.state;
    if (pluginDirectory(paths, root)) {
      for (const key of readdirSync(root).sort()) if (/^(slug|repo)-/.test(key)) collect(kind, key);
    }
  }
  if (!activationOnly && pluginDirectory(paths, paths.connections)) {
    for (const key of readdirSync(paths.connections).sort()) {
      if (!connection.test(key)) continue;
      try {
        const text = read(join(paths.connections, key));
        if ((parsePluginJson(text) as { pluginId: string }).pluginId === id) files.push({ kind: "connection", key, text });
      } catch { /* Leave unidentifiable records untouched. Doctor reports them separately. */ }
    }
  }
  return files;
}

export function readSnapshot(paths: PluginPaths, id: string, expected: string, name: string): LocalFile[] {
  const root = join(paths.snapshots, id, digest.parse(expected));
  if (!digest.safeParse(name).success || !pluginDirectory(paths, root)) throw invalid();
  const text = read(join(root, name + ".json"), Number.MAX_SAFE_INTEGER);
  if (hash(text) !== name) throw invalid();
  const data = snapshot.parse(parsePluginJson(text));
  if (data.id !== id || data.digest !== expected) throw invalid();
  for (const file of data.files) target(paths, id, file);
  return data.files;
}

function replace(paths: PluginPaths, id: string, current: LocalFile[], desired: LocalFile[]) {
  const before = new Map(current.map(file => [target(paths, id, file), file.text]));
  const after = new Map(desired.map(file => [target(paths, id, file), file.text]));
  for (const [path, text] of after) {
    if (before.get(path) === text) continue;
    pluginDirectory(paths, dirname(path), true);
    if (!before.has(path) && lstatSync(path, { throwIfNoEntry: false })) throw invalid();
    writeFileAtomic(path, text, privateFile);
  }
  for (const path of before.keys()) if (!after.has(path)) rmSync(path);
}

const pending = (paths: PluginPaths, id: string) => join(paths.snapshots, id, "pending.json");
const lockPath = (paths: PluginPaths, id: string) => join(paths.locks, "local-" + id + ".lock");
function interrupted(paths: PluginPaths, id: string) {
  return pluginDirectory(paths, join(paths.snapshots, id)) && lstatSync(pending(paths, id), { throwIfNoEntry: false });
}

// The atomic inventory rename is the commit point. A killed writer before it
// has left a complete, content-addressed undo record. Recovery is idempotent.
function recover(paths: PluginPaths, id: string) {
  if (!interrupted(paths, id)) return;
  const { from, to, backup } = journal.parse(parsePluginJson(read(pending(paths, id))));
  const active = readPluginRecord(paths, id).active.digest;
  if (active === from) replace(paths, id, localFiles(paths, id), readSnapshot(paths, id, from, backup));
  else if (active !== to) throw invalid();
  const root = join(paths.artifacts, id, active);
  if (pluginDirectory(paths, root)) protectPluginTree(root);
  rmSync(pending(paths, id));
}

export function recoverInterrupted(paths: PluginPaths, id: string) {
  if (interrupted(paths, id)) withLocalLockSync(paths, id, () => {});
}

// Synchronous connections cannot wait on a writer. Check recovery and mutate
// under one lock so a competing version switch cannot journal old data.
export function withLocalLockSync<T>(paths: PluginPaths, id: string, run: () => T): T {
  pluginDirectory(paths, paths.locks, true);
  const lock = acquireFileLock(lockPath(paths, id));
  if ("heldBy" in lock) throw new StapleError("conflict", "Plugin activation is changing. Try again shortly.");
  try { recover(paths, id); return run(); } finally { lock.release(); }
}

// Only synchronous local writes share this lock. Disable never waits on a
// download, consent prompt or candidate process.
export async function withLocalLock<T>(paths: PluginPaths, id: string, run: () => T) {
  pluginDirectory(paths, paths.locks, true);
  const lock = await waitForFileLock(lockPath(paths, id));
  try { recover(paths, id); return run(); } finally { lock.release(); }
}

export type SwitchStep = "snapshot" | "activation" | "pointer-written" | "committed";
export function switchPlugin(paths: PluginPaths, before: PluginRecord, next: PluginRecord["active"],
  replacement: LocalFile[], rollback: boolean, onStep?: (step: SwitchStep) => void) {
  const { id, active } = before;
  const files = localFiles(paths, id);
  const text = JSON.stringify({ format: 1, id, digest: active.digest, files }) + "\n";
  const backup = hash(text);
  const saved = join(paths.snapshots, id, active.digest, backup + ".json");
  pluginDirectory(paths, dirname(saved), true);
  writeFileAtomic(saved, text, { ...privateFile, validate: path => {
    if (hash(readFileSync(path, "utf8")) !== backup) throw invalid();
  } });
  onStep?.("snapshot");
  writeFileAtomic(pending(paths, id), JSON.stringify({ from: active.digest, to: next.digest, backup }), privateFile);
  try {
    // Pending consent fails closed in live hosts before local state changes.
    replace(paths, id, rollback ? files : files.filter(f => f.kind === "activation"), replacement);
    onStep?.("activation");
    writePluginRecord(paths, { format: 1, id, active: next,
      ...(!rollback && { previous: active, snapshot: backup }) }, () => onStep?.("pointer-written"));
    onStep?.("committed");
  } finally { recover(paths, id); }
  return saved;
}

// The snapshot filename authenticates the complete saved text, including
// workspace keys. A home move must change both references to a renamed file.
export function* movedSnapshots(paths: PluginPaths, keyFor: (key: string) => string) {
  if (!pluginDirectory(paths, paths.snapshots)) return;
  for (const id of readdirSync(paths.snapshots)) {
    const folder = join(paths.snapshots, id);
    if (!pluginIdSchema.safeParse(id).success || !pluginDirectory(paths, folder)) continue;
    const names = new Map<string, string>();
    for (const version of readdirSync(folder)) {
      const root = join(folder, version);
      if (!digest.safeParse(version).success || !pluginDirectory(paths, root)) continue;
      for (const file of readdirSync(root)) {
        if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
        const path = join(root, file);
        const name = file.slice(0, -5);
        const original = read(path, Number.MAX_SAFE_INTEGER);
        if (hash(original) !== name) throw invalid();
        const data = snapshot.safeParse(parsePluginJson(original));
        if (!data.success) continue; // Retain unknown formats byte for byte.
        if (data.data.id !== id || data.data.digest !== version) throw invalid();
        let changed = false;
        for (const entry of data.data.files) {
          const key = keyFor(entry.key);
          if (key !== entry.key) { entry.key = key; changed = true; }
        }
        if (!changed) continue;
        const text = JSON.stringify(data.data) + "\n";
        const next = hash(text);
        names.set(name, next);
        yield { path, name: next + ".json", text };
      }
    }
    if (!names.size) continue;
    for (const [dir, name, field] of [[paths.installed, id + ".json", "snapshot"], [folder, "pending.json", "backup"]] as const) {
      const path = join(dir, name);
      if (!lstatSync(path, { throwIfNoEntry: false })) continue;
      const raw = read(path);
      const record = parsePluginJson(raw) as Record<string, string>;
      const next = names.get(record[field] ?? "");
      if (next) yield { path, name, text: JSON.stringify({ ...record, [field]: next }) + (raw.endsWith("\n") ? "\n" : "") };
    }
  }
}
