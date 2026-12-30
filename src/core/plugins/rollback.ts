import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { StapleError } from "../types.js";
import { checkCompatibility } from "./compatibility.js";
import { withInventoryLock } from "./install.js";
import { contentDigest, pluginDirectory, protectPluginTree, readPluginRecord, readPluginTree, readTreeManifest, sweepArtifacts, type PluginRecord } from "./inventory.js";
import { pluginPaths, type PluginPaths } from "./paths.js";
import { localFiles, readSnapshot, recoverInterrupted, switchPlugin, withLocalLock, type SwitchStep } from "./snapshot.js";
import { assertWorkspaceKey } from "./workspace-key.js";
import { savedActivation, workspaceSlug } from "./update.js";

export interface RollbackPreview {
  id: string;
  version: string;
  digest: string;
  scopes: { name: string; grants: string[] }[];
}

// A workspace may have adopted a repository id after the snapshot. Only
// the database suffix survives adoption. Two clones may have the same slug.
function adoptedKeys(paths: PluginPaths, suffixes: Set<string>) {
  const keys = new Map<string, string>();
  for (const root of [paths.workspaces, paths.state, paths.cursors]) {
    if (!pluginDirectory(paths, root)) continue;
    for (const key of readdirSync(root)) {
      const suffix = key.slice(-13);
      if (!key.startsWith("repo-") || !suffixes.has(suffix) || !pluginDirectory(paths, join(root, key))) continue;
      assertWorkspaceKey(key);
      if (keys.has(suffix) && keys.get(suffix) !== key)
        throw new StapleError("conflict", "More than one repository matches this database. Check the workspace before rollback.");
      keys.set(suffix, key);
    }
  }
  return keys;
}

export function verifyPrevious(paths: PluginPaths, id: string, previous: PluginRecord["active"]) {
  const root = join(paths.artifacts, id, previous.digest);
  if (!pluginDirectory(paths, root)) throw new StapleError("validation", "Previous version missing. Run staple plugins doctor " + id + ".");
  const files = readPluginTree(root);
  const manifest = readTreeManifest(files, previous.source.kind);
  if (manifest.id !== id || contentDigest(files) !== previous.digest)
    throw new StapleError("conflict", "Previous plugin files changed. Run staple plugins doctor " + id + ".");
  const compatibility = checkCompatibility(manifest, { platform: process.platform, nodeVersion: process.versions.node });
  if (!compatibility.compatible) throw new StapleError("protocol_unsupported", compatibility.reasons.join(" "));
  return manifest.version;
}

export async function rollbackPlugin(id: string, options: { home?: string; confirm(preview: RollbackPreview): boolean | Promise<boolean>;
  onStep?(step: SwitchStep): void }) {
  const paths = pluginPaths(options.home);
  const before = readPluginRecord(paths, id);
  recoverInterrupted(paths, id);
  const { previous, snapshot } = before;
  if (!previous || !snapshot) throw new StapleError("validation", "No previous version is available. Run staple plugins info " + id + ".");
  const verify = () => verifyPrevious(paths, id, previous);
  const version = verify();
  const initial = localFiles(paths, id, true);
  const scopes: RollbackPreview["scopes"] = [];
  const files = readSnapshot(paths, id, previous.digest, snapshot).map(file => {
    if (file.kind !== "activation") return file;
    const record = savedActivation(id, file);
    scopes.push({ name: workspaceSlug(record, file.key) ?? file.key, grants: record.scope === "workspace" ? record.grants : [] });
    return { ...file, text: JSON.stringify({ ...record, consent: randomUUID() }) + "\n" };
  });
  if (!await options.confirm({ id, version, digest: previous.digest, scopes })) return { status: "declined" as const };
  return withInventoryLock(paths, () => withLocalLock(paths, id, () => {
    if (JSON.stringify(readPluginRecord(paths, id)) !== JSON.stringify(before) ||
      JSON.stringify(localFiles(paths, id, true)) !== JSON.stringify(initial))
      throw new StapleError("conflict", "Plugin or consent changed. Review the rollback again.");
    verify();
    protectPluginTree(join(paths.artifacts, id, previous.digest));
    const adopted = adoptedKeys(paths, new Set(files.filter(f => f.key.startsWith("slug-")).map(f => f.key.slice(-13))));
    const mapped = files.map(file => {
      const key = file.key.startsWith("slug-") && adopted.get(file.key.slice(-13));
      return key ? { ...file, key } : file;
    });
    const saved = switchPlugin(paths, before, previous, mapped, true, options.onStep);
    sweepArtifacts(paths, id);
    return { status: "restored" as const, version, saved };
  }));
}
