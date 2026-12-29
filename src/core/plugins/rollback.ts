import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StapleError } from "../types.js";
import { checkCompatibility } from "./compatibility.js";
import { withInventoryLock } from "./install.js";
import { contentDigest, pluginDirectory, readPluginRecord, readPluginTree, readTreeManifest, sweepArtifacts } from "./inventory.js";
import { pluginPaths } from "./paths.js";
import { localFiles, readSnapshot, recoverInterrupted, switchPlugin, withLocalLock, type SwitchStep } from "./snapshot.js";
import { savedActivation, workspaceSlug } from "./update.js";

export interface RollbackPreview {
  id: string;
  version: string;
  digest: string;
  scopes: { name: string; grants: string[] }[];
}

export async function rollbackPlugin(id: string, options: { home?: string; confirm(preview: RollbackPreview): boolean | Promise<boolean>;
  onStep?(step: SwitchStep): void }) {
  const paths = pluginPaths(options.home);
  const before = readPluginRecord(paths, id);
  recoverInterrupted(paths, id);
  const { previous, snapshot } = before;
  if (!previous || !snapshot) throw new StapleError("validation", "No previous version is available. Run staple plugins info " + id + ".");
  function verify() {
    const root = join(paths.artifacts, id, previous!.digest);
    if (!pluginDirectory(paths, root)) throw new StapleError("validation", "Previous version missing. Run staple plugins doctor " + id + ".");
    const files = readPluginTree(root);
    const manifest = readTreeManifest(files, previous!.source.kind);
    if (manifest.id !== id || contentDigest(files) !== previous!.digest)
      throw new StapleError("conflict", "Previous plugin files changed. Run staple plugins doctor " + id + ".");
    const compatibility = checkCompatibility(manifest, { platform: process.platform, nodeVersion: process.versions.node });
    if (!compatibility.compatible) throw new StapleError("protocol_unsupported", compatibility.reasons.join(" "));
    return manifest.version;
  }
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
    const saved = switchPlugin(paths, before, previous, files, true, options.onStep);
    sweepArtifacts(paths, id);
    return { status: "restored" as const, version, saved };
  }));
}
