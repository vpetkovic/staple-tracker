import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { pidAlive, waitForFileLock } from "../file-lock.js";
import { StapleError } from "../types.js";
import { readPluginArchive } from "./archive.js";
import { checkCompatibility } from "./compatibility.js";
import { downloadPlugin, type PluginNetwork } from "./github.js";
import { pluginIdSchema } from "./ids.js";
import {
  contentDigest, hashPluginTree, inspectPlugin, pluginDirectory, protectPluginTree, readPluginTree, readTreeManifest,
  removePluginTree, sweepArtifacts, writePluginRecord,
  type InstalledPlugin, type PluginInfo, type PluginRecord,
} from "./inventory.js";
import { pluginPaths, type PluginPaths } from "./paths.js";
import { withLocalLock } from "./snapshot.js";
import { parsePluginSource } from "./source.js";

interface Consent<T> {
  home?: string;
  confirm(plugin: T): Promise<boolean> | boolean;
}
interface InstallOptions extends Consent<InstalledPlugin> {
  network?: PluginNetwork;
  onStep?(step: "staged" | "hashed" | "renamed" | "published" | "pointer-written" | "installed"): void;
}

export async function withInventoryLock<T>(paths: PluginPaths, action: () => Promise<T>): Promise<T> {
  pluginDirectory(paths, paths.locks, true);
  const lock = await waitForFileLock(join(paths.locks, "inventory.lock"));
  try {
    // Consent can take a while. Keep live staging trees. A killed writer may leave
    // either a partial staging tree or the atomic writer's private temp file.
    if (pluginDirectory(paths, paths.staging)) {
      for (const name of readdirSync(paths.staging)) {
        const match = /^install-(?:(\d+)-)?[A-Za-z0-9]{6}$/.exec(name);
        if (match && (!match[1] || !pidAlive(Number(match[1])))) removePluginTree(join(paths.staging, name));
      }
    }
    if (pluginDirectory(paths, paths.installed)) {
      for (const name of readdirSync(paths.installed)) {
        if (/^\.[a-z0-9-]+\.[a-z0-9-]+\.json\.[a-f0-9]{12}\.tmp$/.test(name)) rmSync(join(paths.installed, name), { force: true });
      }
    }
    sweepArtifacts(paths);
    return await action();
  } finally { lock.release(); }
}

export async function withStagedPlugin<T>(input: string, options: Pick<InstallOptions, "home" | "network" | "onStep">,
  review: (plugin: InstalledPlugin, publish: () => string) => Promise<T>): Promise<T> {
  const source = parsePluginSource(input);
  const paths = pluginPaths(options.home);
  const download = source.kind === "github" ? await downloadPlugin(source, options.network) : null;
  pluginDirectory(paths, paths.staging, true);
  const stage = mkdtempSync(join(paths.staging, "install-" + process.pid + "-"));
  try {
    let origin: PluginRecord["active"]["source"];
    let files;
    if (download) {
      origin = { ...download.source, archiveSha256: createHash("sha256").update(download.bytes).digest("hex") };
      files = readPluginArchive(download.bytes, download.stripRoot);
    } else {
      if (source.kind !== "local") throw new StapleError("validation", "Choose a local plugin directory.");
      const path = realpathSync(source.path);
      if ((realpathSync(paths.root) + sep).startsWith(path + sep))
        throw new StapleError("validation", "Choose a plugin directory that does not contain your Staple home.");
      const home = dirname(realpathSync(paths.root));
      origin = { ...source, path: path.startsWith(home + sep) ? "@home/" + relative(home, path).split(sep).join("/") : path };
      files = readPluginTree(path, true);
    }
    for (const file of files) {
      const target = join(stage, file.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.bytes, { flag: "wx", mode: 0o600, flush: true });
    }
    options.onStep?.("staged");
    const manifest = readTreeManifest(files, origin.kind);
    const compatibility = checkCompatibility(manifest, { platform: process.platform, nodeVersion: process.versions.node });
    if (!compatibility.compatible) throw new StapleError("protocol_unsupported", compatibility.reasons.join(" "));
    const id = manifest.id;
    const digest = contentDigest(files);
    const record: PluginRecord = { format: 1, id, active: { digest, source: origin, installedAt: new Date().toISOString() } };
    options.onStep?.("hashed");
    return await review({ ...record, manifest, verification: "verified" }, () => {
      const target = join(paths.artifacts, id, digest);
      pluginDirectory(paths, dirname(target), true);
      // Reuse only an intact tree left by a prior remove or interrupted publication.
      const exists = pluginDirectory(paths, target);
      if (hashPluginTree(exists ? target : stage) !== digest)
        throw new StapleError("conflict", "Plugin files changed. Check the artifact and retry.");
      if (!exists) {
        renameSync(stage, target);
        options.onStep?.("renamed");
      }
      protectPluginTree(target);
      return target;
    });
  } finally { removePluginTree(stage); }
}

export async function installPlugin(input: string, options: InstallOptions) {
  const paths = pluginPaths(options.home);
  return withStagedPlugin(input, options, async (plugin, publish) => {
    const { id, active } = plugin;
    function existing() {
      if (pluginDirectory(paths, paths.installed) && lstatSync(join(paths.installed, id + ".json"), { throwIfNoEntry: false })) {
        const held = inspectPlugin(id, options.home);
        if ("problem" in held) throw new StapleError("conflict", held.problem);
        if (held.active.digest === active.digest) return { status: "unchanged" as const, plugin: held };
        throw new StapleError("conflict", id + " is installed with different content. Run staple plugins update " + id + ".");
      }
    }
    const held = existing();
    if (!held && !await options.confirm(plugin)) return { status: "declined" as const, plugin };
    return withInventoryLock(paths, async () => {
      const current = existing();
      if (current) {
        protectPluginTree(join(paths.artifacts, id, active.digest));
        return current;
      }
      if (held) throw new StapleError("conflict", "Installation changed. Review the source again.");
      publish();
      options.onStep?.("published");
      writePluginRecord(paths, { format: 1, id, active }, () => options.onStep?.("pointer-written"));
      options.onStep?.("installed");
      return { status: "installed" as const, plugin };
    });
  });
}

export async function removePlugin(id: string, options: Consent<PluginInfo> & { purgeState?: boolean }) {
  if (!pluginIdSchema.safeParse(id).success) throw new StapleError("validation", "Use a plugin id in publisher.name form.");
  const paths = pluginPaths(options.home);
  const plugin = inspectPlugin(id, options.home);
  if (!pluginDirectory(paths, paths.installed) || !lstatSync(join(paths.installed, id + ".json"), { throwIfNoEntry: false }))
    throw new StapleError("validation", "Plugin is not installed. Run staple plugins list.");
  if (!await options.confirm(plugin)) return { status: "declined" as const, plugin };
  return withInventoryLock(paths, () => withLocalLock(paths, id, () => {
    if (JSON.stringify(inspectPlugin(id, options.home)) !== JSON.stringify(plugin))
      throw new StapleError("conflict", "Installation changed. Review the removal again.");
    const file = id + ".json";
    const eachWorkspace = (root: string, remove: (dir: string) => void) => {
      if (!pluginDirectory(paths, root)) return;
      for (const key of readdirSync(root)) {
        if (!/^(repo|slug)-/.test(key)) continue;
        const dir = join(root, key);
        if (pluginDirectory(paths, dir)) remove(dir);
      }
    };
    // Revoke before unlinking the pointer so reinstalling identical bytes
    // cannot revive consent. Existing hosts may still have artifact files open.
    if (pluginDirectory(paths, paths.machine)) rmSync(join(paths.machine, file), { force: true });
    eachWorkspace(paths.workspaces, dir => rmSync(join(dir, file), { force: true }));
    if (options.purgeState) {
      eachWorkspace(paths.state, dir => rmSync(join(dir, file), { force: true }));
      eachWorkspace(paths.cursors, dir => rmSync(join(dir, id), { recursive: true, force: true }));
      if (pluginDirectory(paths, paths.snapshots)) rmSync(join(paths.snapshots, id), { recursive: true, force: true });
    }
    rmSync(join(paths.installed, file));
    sweepArtifacts(paths, id);
    return { status: "removed" as const, plugin };
  }));
}
