import { acquireUpdateLock } from "./lock.js";
import fs, { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "../../config/file.js";
import { readCurrent } from "../../install/current.js";
import { readManifest } from "../../install/manifest.js";
import { payloadWorkspaceSchema } from "../../install/payload.js";
import { listInstalledVersions as versionNames } from "../../install/runtime.js";
import { runtimeDir, versionDir, versionsDir } from "../../install/types.js";
import { StapleError } from "../types.js";

function size(path: string): number {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((bytes, name) => bytes + size(join(path, name)), 0);
}

function byInstallTime(home: string) {
  for (const dir of [runtimeDir(home), versionsDir(home)]) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new StapleError("conflict", "Refusing to follow a linked runtime directory: " + dir);
    }
  }
  const current = readCurrent(home);
  return versionNames(home).map(version => {
    const dir = versionDir(home, version);
    let installedAt = lstatSync(dir).mtime.toISOString();
    try {
      const stamp = readManifest(dir).generatedAt;
      if (Number.isFinite(Date.parse(stamp))) installedAt = stamp;
    } catch { /* Fall back to the directory timestamp for incomplete installs. */ }
    return { version, installedAt,
      isCurrent: version === current?.version, isPrevious: version === current?.previousVersion };
  }).sort((a, b) => Date.parse(b.installedAt) - Date.parse(a.installedAt));
}

export function listInstalledVersions(home: string) {
  return byInstallTime(home).map(item => {
    const dir = versionDir(home, item.version);
    let commit: string | null = null;
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (typeof pkg.staple?.commit === "string") commit = pkg.staple.commit;
    } catch { /* Legacy or incomplete install. */ }
    return { ...item, commit, schema: payloadWorkspaceSchema(dir), sizeBytes: size(dir) };
  });
}

export function pruneRetainedVersions(home: string, options: { retainCount?: number; preview?: boolean } = {}) {
  const count = options.retainCount ?? readConfig(home).config.updates.retainVersions;
  if (!Number.isSafeInteger(count) || count < 0) throw new StapleError("validation", "Invalid version retention count.");
  const kept: string[] = [], removed: string[] = [], skippedBusy: string[] = [];
  let extras = 0;
  for (const { version, isCurrent, isPrevious } of byInstallTime(home)) {
    if (isCurrent || isPrevious || extras++ < count) {
      kept.push(version);
      continue;
    }
    try {
      if (!options.preview) fs.rmSync(versionDir(home, version), { recursive: true, force: true });
      removed.push(version);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM") throw error;
      skippedBusy.push(version);
    }
  }
  return { kept, removed, skippedBusy };
}

export function pruneWithLock(home: string) {
  const lock = acquireUpdateLock(home, { operation: "prune", targetVersion: null });
  try { return pruneRetainedVersions(home); }
  finally { lock.release(); }
}
