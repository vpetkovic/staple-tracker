import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installPlugin, removePlugin } from "../src/core/plugins/install.js";
import { listPlugins, inspectPlugin, hashPluginTree, removePluginTree } from "../src/core/plugins/inventory.js";
import { pluginPaths } from "../src/core/plugins/paths.js";

let dir: string, home: string, src: string, marker: string;
const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[0].input;
const yes = () => true;
function fixture(id: string) {
  const folder = join(dir, id);
  mkdirSync(folder);
  writeFileSync(join(folder, "staple-plugin.json"), JSON.stringify({ ...base, id }));
  writeFileSync(join(folder, "main.mjs"), 'import {writeFileSync} from "node:fs"; writeFileSync(' + JSON.stringify(marker) + ', "ran");');
  return folder;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "install-"));
  home = join(dir, "home");
  marker = join(dir, "marker");
  src = fixture("demo.tools");
});
afterEach(() => removePluginTree(dir));

it("copies private regular files offline, verifies content and never runs installed code", async () => {
  for (const skip of [".git", "node_modules"]) {
    mkdirSync(join(src, skip));
    writeFileSync(join(src, skip, "omit"), "ignored");
  }
  const options = { home, confirm: yes, network: { fetcher: async () => { throw Error("unexpected"); } } };
  expect((await installPlugin(src, { ...options, confirm: () => false })).status).toBe("declined");
  expect(listPlugins(home)).toEqual([]);
  const result = await installPlugin(src, options);
  expect(result.status).toBe("installed");
  const paths = pluginPaths(home);
  const plugin = inspectPlugin("demo.tools", home);
  expect(plugin).toMatchObject({ id: "demo.tools", manifest: { ...base, id: "demo.tools" } });
  if ("problem" in plugin) throw Error(plugin.problem);
  const artifact = join(paths.artifacts, plugin.id, plugin.active.digest);
  expect(readdirSync(artifact).sort()).toEqual(["main.mjs", "staple-plugin.json"]);
  expect(hashPluginTree(artifact)).toBe(plugin.active.digest);
  for (const path of [paths.root, paths.installed, paths.locks]) expect(statSync(path).mode & 0o777).toBe(0o700);
  expect(statSync(join(paths.installed, plugin.id + ".json")).mode & 0o777).toBe(0o600);
  expect(statSync(artifact).mode & 0o777).toBe(0o500);
  expect(statSync(join(artifact, "main.mjs")).mode & 0o777).toBe(0o400);
  expect((await installPlugin(src, options)).status).toBe("unchanged");
  writeFileSync(join(src, "main.mjs"), "different");
  await expect(installPlugin(src, options)).rejects.toThrow("staple plugins update demo.tools");
  expect(listPlugins(home, "verify")).toEqual([plugin]);
  expect(existsSync(marker)).toBe(false);
  chmodSync(join(artifact, "main.mjs"), 0o600);
  writeFileSync(join(artifact, "main.mjs"), "tampered");
  expect(inspectPlugin(plugin.id, home)).toHaveProperty("problem");
  await expect(installPlugin(src, options)).rejects.toThrow();
});
it("refuses escaping links, oversize sources, missing entrypoints and incompatible manifests before consent", async () => {
  let asked = false;
  const options = { home, confirm: () => { asked = true; return true; } };
  const extra = join(src, "extra");
  symlinkSync(dir, extra);
  await expect(installPlugin(src, options)).rejects.toThrow();
  rmSync(extra);
  writeFileSync(extra, "");
  truncateSync(extra, 50 * 1024 * 1024 + 1);
  await expect(installPlugin(src, options)).rejects.toMatchObject({ code: "payload_too_large" });
  rmSync(extra);
  rmSync(join(src, "main.mjs"));
  await expect(installPlugin(src, options)).rejects.toThrow(/entrypoint/i);
  writeFileSync(join(src, "main.mjs"), "ok");
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({ ...base, api: { min: "2.0" } }));
  await expect(installPlugin(src, options)).rejects.toThrow(/API/);
  expect(asked).toBe(false);
  expect(listPlugins(home)).toEqual([]);
});
it("isolates bad or newer pointers and never follows storage symlinks", async () => {
  const paths = pluginPaths(home);
  await installPlugin(src, { home, confirm: yes });
  writeFileSync(join(paths.installed, "demo.bad.json"), "{");
  writeFileSync(join(paths.installed, "demo.new.json"), '{"format":2}');
  symlinkSync(join(paths.installed, "demo.tools.json"), join(paths.installed, "demo.link.json"));
  expect(listPlugins(home)).toMatchObject([{ id: "demo.bad", problem: expect.any(String) }, { id: "demo.link", problem: expect.any(String) },
    { id: "demo.new", problem: expect.stringMatching(/newer/i) }, { id: "demo.tools", manifest: { id: "demo.tools" } }]);
  const other = join(dir, "other");
  mkdirSync(other);
  symlinkSync(dir, join(other, "plugins"));
  await expect(installPlugin(src, { home: other, confirm: yes })).rejects.toThrow();
  expect(existsSync(join(dir, "locks"))).toBe(false);
});
it("removes consent before the pointer, deletes artifacts, retains connections, purges only named state", async () => {
  const paths = pluginPaths(home);
  const options = { home, confirm: yes };
  await installPlugin(src, options);
  const id = "demo.tools";
  const file = id + ".json";
  const workspace = join(paths.workspaces, "repo-1");
  const state = join(paths.state, "repo-1");
  for (const folder of [workspace, paths.machine, state, paths.connections, join(paths.cursors, "repo-1", id)]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, file), "{}");
  }
  writeFileSync(join(state, "demo.other.json"), "{}");
  const artifacts = join(paths.artifacts, id);
  const open = join(artifacts, readdirSync(artifacts)[0]!, "main.mjs");
  await removePlugin(id, { ...options, confirm: () => false });
  expect(listPlugins(home)).toHaveLength(1);
  await removePlugin(id, options);
  expect(listPlugins(home)).toEqual([]);
  for (const folder of [workspace, paths.machine]) expect(existsSync(join(folder, file))).toBe(false);
  expect(existsSync(open)).toBe(false);
  for (const path of [join(state, file), join(paths.connections, file)]) expect(existsSync(path)).toBe(true);
  await installPlugin(src, options);
  await removePlugin(id, { ...options, purgeState: true });
  expect(existsSync(join(state, file))).toBe(false);
  expect(existsSync(join(paths.cursors, "repo-1", id))).toBe(false);
  expect(existsSync(join(state, "demo.other.json"))).toBe(true);
  expect(existsSync(join(paths.connections, file))).toBe(true);
});
it("pins archive and content digests independently for an exact GitHub commit", async () => {
  function member(path: string, bytes: Buffer) {
    const h = Buffer.alloc(512);
    h.write("project/" + path);
    h.write(bytes.length.toString(8).padStart(11, "0"), 124);
    h.fill(" ", 148, 156);
    h.write("0", 156);
    h.write(h.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    return Buffer.concat([h, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
  }
  const tgz = gzipSync(Buffer.concat([...readdirSync(src).map(name => member(name, readFileSync(join(src, name)))), Buffer.alloc(1024)]));
  const commit = "a".repeat(40);
  await installPlugin("github:team/tools@" + commit, { home, confirm: yes, network: { fetcher: async () => new Response(tgz) } });
  const plugin = inspectPlugin("demo.tools", home);
  expect(plugin).toMatchObject({ active: { source: { commit, archiveSha256: createHash("sha256").update(tgz).digest("hex") }, digest: hashPluginTree(src) } });
  expect(existsSync(marker)).toBe(false);
});

function worker(source: string, kill = "") {
  return ["--import", "tsx", "--input-type=module", "-e", [
    'import { installPlugin } from "./src/core/plugins/install.ts";',
    'const [home, source, kill] = process.argv.slice(1);',
    'const result = await installPlugin(source, { home, confirm: () => true, onStep: step => {',
    'if (step === kill) process.kill(process.pid, "SIGKILL"); } });',
    'console.log(result.status);',
  ].join("\n"), home, source, kill];
}
it.each(["staged", "hashed", "renamed", "published", "pointer-written", "installed"])("recovers after SIGKILL at %s with the previous inventory intact", async step => {
  const options = { home, confirm: yes };
  await installPlugin(fixture("demo.kept"), options);
  const kept = inspectPlugin("demo.kept", home);
  const child = spawnSync(process.execPath, worker(src, step), { encoding: "utf8", timeout: 15000 });
  expect(child.signal, child.stderr).toBe("SIGKILL");
  expect(child.error).toBeUndefined();
  expect(listPlugins(home).map(r => r.id)).toEqual(step === "installed" ? ["demo.kept", "demo.tools"] : ["demo.kept"]);
  expect(inspectPlugin("demo.kept", home)).toEqual(kept);
  await installPlugin(src, options);
  expect(listPlugins(home).map(r => r.id)).toEqual(["demo.kept", "demo.tools"]);
  expect(readdirSync(pluginPaths(home).staging)).toEqual([]);
  expect(readdirSync(pluginPaths(home).installed).sort()).toEqual(["demo.kept.json", "demo.tools.json"]);
});
it("serializes competing processes installing the same and unrelated plugins", async () => {
  const other = fixture("demo.other");
  const replies = await Promise.all([src, other, src, other].map(path => promisify(execFile)(process.execPath, worker(path))));
  expect(replies.map(r => r.stdout.trim()).sort()).toEqual(["installed", "installed", "unchanged", "unchanged"]);
  expect(listPlugins(home).map(p => p.id)).toEqual(["demo.other", "demo.tools"]);
});
it("refuses a staging tree swapped for a symbolic link during consent", async () => {
  const paths = pluginPaths(home);
  const pending = installPlugin(src, { home, confirm: () => {
    const stage = join(paths.staging, readdirSync(paths.staging)[0]!);
    rmSync(stage, { recursive: true });
    symlinkSync(src, stage, "dir");
    return true;
  } });
  await expect(pending).rejects.toThrow();
  expect(listPlugins(home)).toEqual([]);
  expect(existsSync(join(src, "main.mjs"))).toBe(true);
});
it.each(["damaged", "unreadable", "newer"])("previews and removes %s plugins and allows reinstallation", async kind => {
  const paths = pluginPaths(home);
  const id = "demo.tools";
  const options = { home, confirm: yes };
  const { plugin } = await installPlugin(src, options);
  mkdirSync(paths.machine, { recursive: true });
  writeFileSync(join(paths.machine, id + ".json"), "{}");
  if (kind === "damaged") {
    const main = join(paths.artifacts, id, plugin.active.digest, "main.mjs");
    chmodSync(main, 0o600);
    writeFileSync(main, "changed");
  } else writeFileSync(join(paths.installed, id + ".json"), kind === "newer" ? '{"format":3}' : "{");
  await expect(installPlugin(src, options)).rejects.toThrow("staple plugins remove demo.tools");
  const preview = await removePlugin(id, { home, confirm: () => false });
  expect(preview).toMatchObject({ status: "declined", plugin: { id, problem: expect.any(String) } });
  expect(existsSync(join(paths.machine, id + ".json"))).toBe(true);
  await removePlugin(id, options);
  for (const path of [join(paths.machine, id + ".json"), join(paths.artifacts, id), join(paths.installed, id + ".json")])
    expect(existsSync(path)).toBe(false);
  expect((await installPlugin(src, options)).status).toBe("installed");
});
it("sweeps only unreferenced trees and preserves active, previous, and unreadable records", async () => {
  const paths = pluginPaths(home);
  const options = { home, confirm: yes };
  const { plugin } = await installPlugin(src, options);
  const id = plugin.id;
  const held = join(paths.installed, id + ".json");
  const record = JSON.parse(readFileSync(held, "utf8"));
  const prev = "a".repeat(64);
  const extra = "b".repeat(64);
  writeFileSync(held, JSON.stringify({ ...record, previous: { ...record.active, digest: prev } }));
  writeFileSync(join(paths.installed, "demo.unknown.json"), "{");
  const tree = (id: string, digest: string) => join(paths.artifacts, id, digest);
  const keep = [tree(id, prev), tree("demo.unknown", extra), tree(id, plugin.active.digest)];
  const remove = [tree(id, extra), tree("demo.removed", extra)];
  for (const path of [...keep, ...remove]) mkdirSync(path, { recursive: true });
  const previous = join(tree(id, prev), "main.mjs");
  writeFileSync(previous, "retained", { mode: 0o600 });
  await installPlugin(src, options);
  for (const path of keep) expect(existsSync(path)).toBe(true);
  expect(statSync(previous).mode & 0o777).toBe(0o400);
  for (const path of remove) expect(existsSync(path)).toBe(false);
});
it("lists by manifest only and marks the verification mode", async () => {
  const { plugin } = await installPlugin(src, { home, confirm: yes });
  expect(inspectPlugin(plugin.id, home)).toMatchObject({ verification: "verified" });
  const folder = join(pluginPaths(home).artifacts, plugin.id, plugin.active.digest);
  chmodSync(folder, 0o700);
  rmSync(join(folder, "main.mjs"));
  expect(listPlugins(home)).toMatchObject([{ id: plugin.id, verification: "manifest" }]);
  expect(inspectPlugin(plugin.id, home, "manifest")).toMatchObject({ verification: "manifest" });
  expect(inspectPlugin(plugin.id, home)).toMatchObject({ problem: expect.stringContaining("staple plugins remove demo.tools") });
});

it("keeps prompts outside the inventory lock and rechecks a replacement before removal", async () => {
  const paths = pluginPaths(home);
  const unlocked = () => {
    expect(existsSync(join(paths.locks, "inventory.lock"))).toBe(false);
    return true;
  };
  await installPlugin(src, { home, confirm: unlocked });
  await expect(removePlugin("demo.tools", { home, confirm: async () => {
    unlocked();
    await removePlugin("demo.tools", { home, confirm: yes });
    writeFileSync(join(src, "main.mjs"), "replacement");
    await installPlugin(src, { home, confirm: yes });
    return true;
  } })).rejects.toMatchObject({ code: "conflict" });
  expect(listPlugins(home)).toHaveLength(1);
});
it("keeps sources inside a relocated home portable", async () => {
  const { plugin } = await installPlugin(src, { home: dir, confirm: yes });
  expect(JSON.stringify(plugin.active)).not.toContain(dir);
});

it("protects nested files before publishing and repairs lost protection on digest reuse", async () => {
  const paths = pluginPaths(home);
  mkdirSync(join(src, "lib"));
  writeFileSync(join(src, "lib", "helper.py"), "answer = 42");
  const artifact = join(paths.artifacts, "demo.tools", hashPluginTree(src));
  const lib = join(artifact, "lib");
  const helper = join(lib, "helper.py");
  function check() {
    expect(statSync(artifact).mode & 0o777).toBe(0o500);
    expect(statSync(lib).mode & 0o777).toBe(0o500);
    expect(statSync(helper).mode & 0o777).toBe(0o400);
  }
  await installPlugin(src, { home, confirm: yes, onStep(step) {
    if (step === "published") {
      expect(listPlugins(home)).toEqual([]);
      check();
    }
  } });
  chmodSync(lib, 0o700);
  chmodSync(helper, 0o600);
  expect((await installPlugin(src, { home, confirm: yes })).status).toBe("unchanged");
  check();
  await removePlugin("demo.tools", { home, confirm: yes });
  expect(existsSync(artifact)).toBe(false);
});

it("cleans read-only staging and orphan trees without following a link", async () => {
  const paths = pluginPaths(home);
  const stage = join(paths.staging, "install-Ab0001");
  const orphan = join(paths.artifacts, "demo.orphan", "f".repeat(64));
  const other = join(dir, "kept");
  mkdirSync(other, { mode: 0o700 });
  writeFileSync(join(other, "marker"), "kept");
  for (const folder of [stage, orphan]) {
    mkdirSync(folder, { recursive: true });
    symlinkSync(other, join(folder, "link"));
    writeFileSync(join(folder, "file"), "", { mode: 0o400 });
    chmodSync(folder, 0o500);
  }
  await installPlugin(src, { home, confirm: yes });
  expect(existsSync(stage)).toBe(false);
  expect(existsSync(orphan)).toBe(false);
  expect(statSync(other).mode & 0o777).toBe(0o700);
  expect(readFileSync(join(other, "marker"), "utf8")).toBe("kept");
});
