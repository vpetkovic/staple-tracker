import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import type { Context, Handlers, PluginError } from "../examples/plugins/sdk/index.js";
import type { Capability } from "../src/core/plugins/compatibility.js";
import type { PluginErrorCode, PluginMethod, RpcParams } from "../src/core/plugins/protocol.js";
import { ensureDeviceId } from "../src/core/cloud/device.js";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { initWorkspace } from "../src/core/workspace.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { writeFakePayload } from "./fixtures/install-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";

const root = mkdtempSync(join(tmpdir(), "plugin-examples-"));
const env = {
  PATH: process.env.PATH?.split(delimiter).filter(entry => !entry.includes("node_modules")).join(delimiter),
  HOME: root, XDG_CONFIG_HOME: root, TMPDIR: root,
  STAPLE_HOME: join(root, "home"), STAPLE_NO_UPDATE_CHECK: "1", NODE_NO_WARNINGS: "1",
};
const options = { env, cwd: root, encoding: "utf8", timeout: 30_000 } as const;
const bin = join(root, "prefix/node_modules/staple-cli/staple.mjs");
const github = join(root, "github.mjs");
const examples = ["template", "notify-webhook", "tiny-issues"];
const project = (name: string) => join(root, name, name);

beforeAll(() => {
  const tarball = execFileSync("npm", ["pack", testPackageDir(), "--silent", "--ignore-scripts"], options).trim();
  execFileSync("npm", ["install", "--prefix", "prefix", "--offline", "--ignore-scripts", "--no-fund", "--no-audit",
    join(root, tarball)], options);
  // Only the GitHub transport is replaced. Staple reads and checks the actual release archive.
  writeFileSync(github, `
    import { readFileSync } from "node:fs";
    globalThis.fetch = async url => {
      if (url.endsWith("/git/ref/tags/v1")) return Response.json({ object: { type: "commit", sha: "a".repeat(40) } });
      if (url.endsWith("/releases/tags/v1")) return Response.json({ id: 1, tag_name: "v1", assets: [{ id: 2, name: "staple-plugin.tgz" }] });
      if (url.endsWith("/releases/assets/2")) return new Response(readFileSync(process.env.ASSET));
      throw new Error("Unexpected URL " + url);
    };
  `);
  for (const name of examples) {
    const cwd = project(name);
    for (const folder of ["sdk", name]) {
      cpSync(join("examples/plugins", folder), join(root, name, folder), {
        recursive: true, filter: file => !["dist", "node_modules", "staple-plugin.tgz"].includes(basename(file)),
      });
    }
    execFileSync(process.execPath, ["../sdk/build.mjs"], { ...options, cwd });
    const output = execFileSync(process.execPath, ["--test", "--test-reporter=tap"], { ...options, cwd });
    expect(output).toMatch(/# pass [1-9]/);
    expect(execFileSync("tar", ["-tzf", "staple-plugin.tgz"], { ...options, cwd }).trim().split("\n").sort())
      .toEqual(["LICENSE", "main.mjs", "staple-plugin.json"]);
  }
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  removePluginTree(root);
});

it("keeps the optional SDK types aligned with protocol 1.0", () => {
  type Method = Exclude<PluginMethod, "initialize" | "shutdown">;
  expectTypeOf<keyof Handlers>().toEqualTypeOf<Method>();
  expectTypeOf<PluginError["code"]>().toEqualTypeOf<PluginErrorCode>();
  expectTypeOf<Context["grants"]>().toEqualTypeOf<Capability[]>();
  type ParametersByMethod = { [M in Method]: Parameters<NonNullable<Handlers[M]>>[0] };
  expectTypeOf<{ [M in Method]: RpcParams<M> }>().toMatchTypeOf<ParametersByMethod>();
});

it("lets a plugin start many host calls at once without passing the limit of 32 in flight", async () => {
  const main = join(root, "many.mjs");
  writeFileSync(main, stripTypeScriptTypes(readFileSync("examples/plugins/sdk/index.ts", "utf8")) + `
    serve({ "command.run": async ({ name }, { call }) => {
      const answers = await Promise.all(Array.from({ length: 80 }, (_, n) => call("task.read", { ref: name + n })));
      return answers.length;
    } });`);
  const child = spawn(process.execPath, [main], { stdio: ["pipe", "pipe", "inherit"] });
  onTestFinished(() => { child.kill(); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const take = async (count: number) => { const calls = []; while (calls.length < count) calls.push(await next()); return calls; };
  // Requests are handled in order, so an answer to this one proves nothing more was waiting to be written.
  const quiet = async () => { send({ id: "check", method: "initialize", params: {} }); expect((await next()).id).toBe("check"); };
  const run = (id: number, name: string) => send({ id, method: "command.run", params: { invocationId: "run" + id, name, input: {} } });

  send({ id: 0, method: "initialize", params: { version: "1.0", scope: { type: "workspace", slug: "demo", prefix: "DEMO" }, grants: ["task.read"], config: {} } });
  await next();
  run(1, "old");
  const cancelled = await take(32);
  await quiet();
  send({ method: "$/cancel", params: { id: 1 } });
  run(2, "new");
  await quiet();
  // The host still answers what it started, which frees places for the next command only.
  for (const call of cancelled) send({ id: call.id, result: null });
  let answered = 0;
  for (let waiting = await take(32); waiting.length; waiting = await take(Math.min(32, 80 - answered))) {
    expect(waiting.every(call => call.params.ref.startsWith("new"))).toBe(true);
    await quiet();
    for (const call of waiting) send({ id: call.id, result: null });
    answered += waiting.length;
  }
  expect(await next()).toMatchObject({ id: 2, result: 80 });
});

function packed({ home, dbPath }: { home: string; dbPath: string }, entry = bin) {
  const args = (...words: string[]) => [...words, "--db", dbPath];
  function invoke(words: string[], extra = {}) {
    return spawnSync(entry, args(...words), {
      ...options, cwd: home, env: { ...env, STAPLE_HOME: home, ...extra },
    });
  }
  function run(words: string[], extra = {}) {
    const result = invoke(words, extra);
    expect(result.status, words.join(" ") + ": " + (result.error ?? result.stderr)).toBe(0);
    return result.stdout.trim();
  }
  function refused(...words: string[]) {
    const result = invoke(words);
    expect(result.status, result.stderr).toBeGreaterThan(0);
    return result.stderr;
  }
  return { args, run, refused };
}

it("requires fresh consent and restores the right state after a broken upgrade", () => {
  const home = join(root, "author");
  vi.stubEnv("STAPLE_HOME", home);
  function workspace(slug: string) {
    const { dbPath, store } = initWorkspace({ global: true, slug });
    store.db.close();
    const { run } = packed({ home, dbPath });
    return (...words: string[]) => run(["plugins", ...words, "--ws", slug]);
  }
  const first = workspace("first"), second = workspace("second");
  const { run, refused } = packed({ home, dbPath: join(home, "unused.db") });
  const dir = join(root, "memory");
  const id = "example.memory";
  const trace = join(root, "starts");
  const main = join(dir, "main.mjs");
  mkdirSync(dir);
  copyFileSync("test/fixtures/plugins/commands.mjs", main);
  function release(version: string, capabilities: string[]) {
    const template = JSON.parse(readFileSync(join(project("template"), "staple-plugin.json"), "utf8"));
    writeFileSync(join(dir, "staple-plugin.json"), JSON.stringify({
      ...template, id, version, name: "Memory", description: "Remember a value in this workspace.",
      config: [{ key: "trace", label: "Trace", type: "string", default: trace }],
      capabilities: capabilities.map(name => ({ name, reason: "Remember a value." })),
      contributes: { commands: [
        { name: "load", title: "Load", description: "Read the value.", access: "read", input: [] },
        { name: "save", title: "Save", description: "Write the value.", access: "write", input: [
          { key: "value", label: "Value", type: "string", required: true },
          { key: "baseRevision", label: "Revision", type: "number", integer: true, required: true },
        ] },
      ] },
    }));
  }
  const load = (ws: typeof first) => JSON.parse(ws("run", id, "load", "--json")).output;
  const save = (ws: typeof first, value: string, baseRevision: number) =>
    JSON.parse(ws("run", id, "save", JSON.stringify({ value, baseRevision }), "--json")).output;
  release("1.0.0", ["state.get", "state.put"]);
  expect(refused("plugins", "add", dir)).toContain("does not sandbox");
  expect(run(["plugins", "list", "--json"])).toBe("[]");
  run(["plugins", "add", dir, "--yes"]);
  expect(refused("plugins", "enable", id, "--yes")).toContain("--ws");
  first("enable", id, "--grant-requested", "--yes");
  second("enable", id, "--grant", "state.get", "--yes");
  expect(existsSync(trace)).toBe(false);
  expect(save(first, "before", 0)).toEqual({ revision: 1 });
  expect(load(second)).toEqual({ revision: 0, value: null });
  expect(save(second, "wrong", 0)).toBe("forbidden");

  release("2.0.0", ["state.get", "state.put", "task.read"]);
  expect(refused("plugins", "update", id)).toContain("task.read");
  run(["plugins", "update", id, "--yes"]);
  expect(first("grants", id)).not.toContain("task.read");
  first("grants", id, "--grant", "task.read", "--yes");
  expect(first("grants", id)).toContain("task.read");
  expect(second("grants", id)).not.toContain("task.read");
  expect(save(first, "after", 1)).toEqual({ revision: 2 });

  writeFileSync(main, "process.exit(1)");
  expect(refused("plugins", "update", id, "--yes")).toMatch(/handshake|startup/);
  expect(load(first)).toEqual({ revision: 2, value: "after" });
  expect(run(["plugins", "rollback", id, "--yes"])).toContain("1.0.0");
  expect(load(first)).toEqual({ revision: 1, value: "before" });
  expect(first("grants", id)).not.toContain("task.read");
  expect(load(second)).toEqual({ revision: 0, value: null });
}, 60_000);

const ws = ["--ws", "demo"];
const provider = "example.tiny-issues";

it.each(["directory", "release"])("runs all examples from a %s against the packed CLI", async source => {
  const repositoryId = "5eed0000-0000-4000-8000-000000000cab";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId }), repositoryId);
  onTestFinished(() => fleet.close());
  const local = source === "directory";
  // CLI subprocesses must read the same device identity that Fleet binds in memory.
  function connect(name: string) {
    const machine = fleet.prepare(name, { slug: "demo" });
    return fleet.connect(name, machine, ensureDeviceId(machine.home));
  }
  const a = connect("a"), b = connect("b");
  onTestFinished(() => { for (const { home } of [a, b]) removePluginTree(home); });
  await a.sync();
  await b.sync();
  const { home } = a;
  const { run } = packed(a);
  for (const name of examples) {
    const folder = project(name);
    const target = local ? join(folder, "dist") : "github:example/" + name + "@v1";
    const result = run(["plugins", "add", target, "--yes"], local ? {} : {
      NODE_OPTIONS: "--import=" + pathToFileURL(github).href, ASSET: join(folder, "staple-plugin.tgz"),
    });
    expect(result).toContain("Installed example.");
  }

  const notes = "example.release-notes";
  run(["plugins", "enable", notes, ...ws, "--grant", "task.list", "--yes"]);
  const network = join(home, "network.log");
  const offline = {
    STAPLE_NETWORK_SPY_LOG: network,
    NODE_OPTIONS: "--import=" + pathToFileURL("test/fixtures/network-spy-preload.mjs").href,
  };
  run(["ls", ...ws], offline);
  run(["plugins", "doctor"], offline);
  expect(existsSync(network)).toBe(false);
  const draft = () => run(["plugins", "run", notes, "draft", "{}", ...ws]);
  expect(draft()).toContain("Nothing finished yet");

  const task = await replayWebhook(a, b);
  expect(draft()).toContain("Keep maps offline");
  await linkIssue(a, b, task, local);
}, 60_000);

async function stop(child: ChildProcess | undefined, signal: NodeJS.Signals) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  child.kill(signal);
  await exit;
}

async function replayWebhook(a: Machine, b: Machine) {
  const { home, dir: cwd } = a;
  const { args, run } = packed(a);
  const received: string[] = [];
  const seen = new Set<string>();
  const effects: string[] = [];
  const receiver = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const event = JSON.parse(body);
    const key = String(req.headers["idempotency-key"]);
    if (req.headers.authorization !== "Bearer demo" || key !== event.key) return res.writeHead(403).end();
    received.push(key);
    if (!seen.has(key)) {
      seen.add(key);
      effects.push(event.title);
    }
    // Leave the first response open so the watcher cannot acknowledge the effect.
    if (received.length > 1) res.writeHead(204).end();
  }).listen(0, "127.0.0.1");
  await once(receiver, "listening");
  const address = receiver.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  const credentials = { HOOK_URL: "http://127.0.0.1:" + address.port, HOOK_TOKEN: "demo" };
  const webhook = "example.notify-webhook";
  let child: ChildProcess | undefined;
  let output = "";
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
  const start = async (replay = false) => {
    output = "";
    const selection = replay ? ["--subscription", webhook + "/notify", "--replay-from", "1"] : ["--plugin", webhook];
    child = spawn(bin, args("plugins", "watch", ...ws, ...selection), {
      cwd, env: { ...env, STAPLE_HOME: home, ...credentials },
    });
    child.stdout!.on("data", bytes => { output += bytes; });
    child.stderr!.on("data", bytes => { output += bytes; });
    await wait(() => expect(output).toContain("Watching demo"));
  };
  try {
    run(["plugins", "enable", webhook, ...ws, "--set", "url=HOOK_URL", "--set", "token=HOOK_TOKEN", "--yes"], credentials);
    await start();
    // A synced completion and a plugin-authored completion precede the local one.
    // The local delivery is a barrier for both, including on replay.
    b.use();
    const remote = b.store.createIssue({ title: "From another device" });
    b.store.updateIssue(remote.id, { status: "done" });
    await b.sync();
    await a.sync();
    expect(a.store.getIssue(remote.id).status).toBe("done");
    const generated = a.store.createIssue({ title: "From another plugin" });
    a.store.updateIssue(generated.id, { status: "done" }, "plugin:example.other");
    const task: string = JSON.parse(run(["new", "Keep maps offline", ...ws, "--json"])).identifier;
    run(["done", task, ...ws]);
    await wait(() => expect(received, output).toHaveLength(1));
    await stop(child, "SIGKILL");
    await start();
    await wait(() => expect(output).toContain("Delivered"));
    await stop(child, "SIGINT");
    expect(received).toEqual([expect.stringMatching(/:task.completed$/), received[0]]);
    await start(true);
    await wait(() => expect(output).toContain("Delivered"));
    await stop(child, "SIGINT");
    expect(received).toEqual([received[0], received[0], received[0]]);
    expect(effects).toEqual(["Keep maps offline"]);
    expect(run(["plugins", "subscriptions", ...ws])).toContain("lag 0");
    return task;
  } finally {
    await stop(child, "SIGKILL");
    receiver.close();
    receiver.closeAllConnections();
  }
}

async function linkIssue(a: Machine, b: Machine, task: string, checkRecovery: boolean) {
  const { run, refused } = packed(a);
  const child = spawn(process.execPath, ["fixture.mjs", "0"], { cwd: project("tiny-issues"), env });
  try {
    const [line] = await once(child.stdout!, "data", { signal: AbortSignal.timeout(5000) });
    const port = String(line).trim().split(" ").at(-1);
    expect(refused("plugins", "enable", provider, ...ws, "--yes")).toContain("staple plugins enable " + provider);
    run(["plugins", "enable", provider, "--yes"]);
    const connection = JSON.parse(run(["integrations", "configure", "--provider", "example.tiny-issues/issues",
      "--set", "host=bugs.example", "--set", "fixturePort=" + port]));
    expect(run(["integrations", "containers", "--connection", connection.id])).toContain("maps");
    run(["integrations", "map", ...ws, "--connection", connection.id, "--container", "maps"]);
    const url = "https://bugs.example/issues/MAP-1";
    expect(run(["integrations", "search", ...ws, "--text", "offline"])).toContain(url);
    expect(run(["integrations", "link", ...ws, "--ref", task, "--url", url, "--confirmed"])).toContain("MAP-1");

    if (checkRecovery) await recoverProvider(a, b, task, url);
  } finally {
    await stop(child, "SIGKILL");
  }
}

async function recoverProvider(a: Machine, b: Machine, task: string, url: string) {
  const { run } = packed(a);
  await a.sync();
  await b.sync();
  const peer = packed(b);
  const targets = JSON.parse(peer.run(["integrations", "mapping", ...ws])).targets;
  expect(targets).toMatchObject([{ providerId: provider + "/issues", containerId: "maps", connectionId: null }]);
  expect(peer.run(["settings", "get", "integrations.pluginMapping", ...ws])).toContain(provider);
  expect(peer.run(["integrations", "list", ...ws, "--ref", task])).toContain(url);
  expect(peer.run(["plugins", "list", "--json"])).toBe("[]");
  expect(existsSync(join(b.home, "plugins", "activation"))).toBe(false);
  expect(existsSync(join(b.home, "plugins", "connections"))).toBe(false);
  expect(existsSync(join(b.home, "plugins", "cursors"))).toBe(false);
  const cached = () => JSON.parse(run(["integrations", "list", ...ws, "--ref", task]))[0].resource;
  const original = cached();
  expect(original.url).toBe(url);
  run(["plugins", "remove", provider, "--yes"]);
  expect(cached()).toMatchObject({ id: original.id, url, title: "Keep maps offline" });
  run(["plugins", "add", join(project("tiny-issues"), "dist"), "--yes"]);
  expect(cached()).toMatchObject({ id: original.id, url });
  run(["plugins", "enable", provider, "--yes"]);
  expect(run(["integrations", "refresh", ...ws, "--resource", original.id])).toContain(url);

  switchRuntime(a, task, url, original.id);
}

function switchRuntime(a: Machine, task: string, url: string, resource: string) {
  const { run } = packed(a);
  // A retained runtime with no plugin support exercises the install pointer independently
  // of plugin rollback. The old-registry sync suite covers editing unknown settings.
  const previous = writeFakePayload(join(root, "previous"), "0.0.9");
  const binDir = join(root, "bin");
  const install = (...args: string[]) => run(["install", ...args, "--yes", "--bin-dir", binDir, "--no-hooks", "--no-telemetry"]);
  install("--from", previous);
  install("--from", testPackageDir());
  const launcher = packed(a, join(binDir, "staple"));
  expect(launcher.run(["plugins", "list"])).toContain(provider);
  expect(install("--rollback")).toContain("0.0.9");
  expect(launcher.run(["--version"])).toContain("0.0.9");
  install("--rollback");
  expect(launcher.run(["integrations", "list", ...ws, "--ref", task])).toContain(url);
  expect(launcher.run(["integrations", "refresh", ...ws, "--resource", resource])).toContain(url);
}
