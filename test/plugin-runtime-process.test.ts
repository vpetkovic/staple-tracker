import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { installPlugin, withInventoryLock } from "../src/core/plugins/install.js";
import { hashPluginTree, removePluginTree } from "../src/core/plugins/inventory.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import { PluginPool, type PluginSession } from "../src/core/plugins/pool.js";
import { testPackageDir } from "./fixtures/package-payload.js";

const manifest = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[0].input;
const id = manifest.id;
let home: string, trace: string, src: string, artifact: string, pool: PluginPool, session: PluginSession;
let sequence = 0;
const command = (name: string) => ({ name, input: {}, invocationId: String(++sequence) });
const run = (name = "good", options = {}) => pool.request(session, "command.run", command(name), options);
const pid = async () => ((await run()).output as { pid: number }).pid;
const entries = () => existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n").map(s => JSON.parse(s)) : [];
function gone(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
}
async function install(entrypoint = manifest.entrypoint) {
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({ ...manifest, entrypoint }));
  const { plugin } = await installPlugin(src, { home, confirm: () => true });
  const digest = plugin.active.digest;
  artifact = join(pluginPaths(home).artifacts, id, digest);
  session = { id, digest, scope: { type: "workspace", key: "repo-1", slug: "demo", prefix: "DEMO" },
    config: { trace }, isActive: () => true };
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "runtime-"));
  trace = join(home, "trace");
  src = join(home, "src");
  mkdirSync(src);
  copyFileSync("test/fixtures/plugins/stdio.mjs", join(src, "main.mjs"));
  await install();
  pool = new PluginPool({ home, startupMs: 750, shutdownMs: 200, backoffMs: 50 });
});
afterEach(async () => {
  await pool?.dispose();
  vi.unstubAllEnvs();
  try {
    const pids = new Set<number>(entries().flatMap(e => [e.pid, e.child]).filter(Boolean));
    await vi.waitFor(() => expect([...pids].filter(pid => !gone(pid))).toEqual([]), { timeout: 2500 });
    const db = openDb(":memory:");
    try {
      migrateWorkspace(db);
      expect(new WorkspaceStore(db, "demo", "DEMO").createIssue({ title: "Still usable" }).title).toBe("Still usable");
    } finally { db.close(); }
  } finally { removePluginTree(home); }
});

it("shares a first launch and negotiates before work, then shuts down cleanly", async () => {
  expect(entries()).toHaveLength(0);
  const calls = await Promise.all([run(), run(), run()]);
  expect(calls[0]?.output).toMatchObject({ cwd: artifact, exec: process.execPath, args: [] });
  expect(new Set(calls.map(c => JSON.stringify(c.output))).size).toBe(1);
  expect(entries()[0]).toMatchObject({ method: "initialize", version: "1.0", host: "Staple", grants: [],
    scope: { type: "workspace", slug: "demo", prefix: "DEMO" } });
  expect(entries()[0].scope).not.toHaveProperty("key");
  await pool.dispose();
  expect(entries().at(-1)).toMatchObject({ clean: true });
  await expect(run()).rejects.toThrow(/disposed/);
});
it("passes literal argv to an explicit local executable without shell expansion", async () => {
  removePluginTree(pluginPaths(home).root);
  const args = ["literal $HOME", "*", "; echo surprise"];
  await install({ type: "command", command: process.execPath, args: ["main.mjs", ...args] });
  expect((await run()).output).toMatchObject({ args });
});
it("verifies the consented artifact on launch and never hashes for reuse", async () => {
  const first = await pid();
  chmodSync(join(artifact, "main.mjs"), 0o600);
  writeFileSync(join(artifact, "main.mjs"), "throw Error()");
  expect(await pid()).toBe(first);
  session.config = { trace, changed: true };
  await expect(run()).rejects.toThrow(/acme.tools.*remove/);
  expect(entries().filter(e => e.method === "initialize")).toHaveLength(1);
});
it("rejects a stale consent digest and unavailable executable before work", async () => {
  session.digest = "b".repeat(64);
  await expect(run()).rejects.toThrow(/acme.tools.*enable/);
  removePluginTree(pluginPaths(home).root);
  await install({ type: "command", command: join(home, "missing"), args: [] });
  await expect(run()).rejects.toThrow(/acme.tools.*executable/);
  expect(entries()).toHaveLength(0);
});
it("rechecks activation even under the inventory lock and after a slow handshake", async () => {
  let active = true;
  session.isActive = () => active;
  await run();
  active = false;
  await withInventoryLock(pluginPaths(home), async () => {
    await expect(run()).rejects.toThrow(/acme.tools.*enable/);
  });
  active = true;
  session.config = { trace, mode: "slow" };
  const startup = run();
  await vi.waitFor(() => expect(entries().filter(e => e.method === "initialize")).toHaveLength(2));
  active = false;
  await expect(startup).rejects.toThrow(/acme.tools.*enable/);
  expect(entries().filter(e => e.method === "command.run")).toHaveLength(1);
});
it("separates workspaces and machine processes, scoping callbacks to the requesting invocation", async () => {
  const first = await pid();
  const handlers = { "state.get": vi.fn(() => ({ value: "ok", revision: 1 })) };
  expect((await run("callback", { handlers })).output).toEqual({ value: "ok", revision: 1 });
  expect((await run("callback")).output).toBe("method_not_available");
  const other = { ...session, scope: { type: "workspace" as const, slug: "other", prefix: "OTHER", key: "repo-2" } };
  await pool.request(other, "command.run", command("good"));
  const machine = { ...session, scope: { type: "machine" as const } };
  for (let i = 0; i < 2; i++) expect(await pool.request(machine, "provider.health", {
    providerId: id + "/cards", host: "example.org", config: {},
  }, { handlers })).toEqual({ state: "ready", scopeId: "method_not_available" });
  expect(handlers["state.get"]).toHaveBeenCalledOnce();
  expect(await pid()).toBe(first);
  expect(entries().filter(e => e.method === "initialize")).toHaveLength(3);
});
it("replaces a process when config, grants, variable names or values change", async () => {
  vi.stubEnv("TEST_KEY", "dummy-one").stubEnv("OTHER_KEY", "dummy-one");
  const pids = [await pid()];
  session.config = { trace, feature: true };
  pids.push(await pid());
  session.grants = ["task.read"];
  pids.push(await pid());
  session.envNames = ["TEST_KEY"];
  pids.push(await pid());
  session.envNames = ["OTHER_KEY"];
  pids.push(await pid());
  vi.stubEnv("OTHER_KEY", "dummy-two");
  pids.push(await pid());
  expect(new Set(pids).size).toBe(6);
});
it("filters inherited variables and bounds, rotates and redacts diagnostics even across writes", async () => {
  const value = "dummy-redaction-example";
  vi.stubEnv("TEST_KEY", value).stubEnv("UNRELATED", "unused").stubEnv("GH_TOKEN", "unused").stubEnv("STAPLE_DB", "unused");
  session.envNames = ["TEST_KEY"];
  const { names, supplied } = (await run("environment")).output as { names: string[]; supplied: boolean };
  expect(supplied).toBe(true);
  for (const key of ["UNRELATED", "GH_TOKEN", "STAPLE_DB"]) expect(names).not.toContain(key);
  await run("stderr");
  const failure = await run("error").catch(e => e);
  expect(failure).toMatchObject({ code: "auth", message: expect.stringMatching(/Plugin acme.tools: .*Denied +\[redacted\]/),
    detail: { pluginCode: "auth", retryAfterSeconds: 42 } });
  expect(failure.message.length).toBeLessThan(1100);
  expect(failure.message).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  expect(failure.message + JSON.stringify(failure.detail)).not.toContain(value);
  await pool.dispose();
  const log = join(pluginPaths(home).logs, id + ".log");
  for (const path of [log, log + ".1"]) {
    expect(statSync(path).size).toBeLessThanOrEqual(1024 * 1024);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).not.toContain(value);
  }
  expect(readFileSync(log, "utf8")).toContain("before [redacted] after");
});
it.each(["crash-start", "never", "wrong"])("bounds startup and refuses work on %s", async mode => {
  session.config = { trace, mode };
  await expect(run()).rejects.toThrow(/acme.tools/);
  expect(entries().map(e => e.method)).toEqual(["initialize"]);
});
it.each(["noise", "crash", "flood"])("isolates %s mid-request and backs off without auto-restarting", async name => {
  await expect(run(name)).rejects.toThrow(/acme.tools/);
  await expect(run()).rejects.toThrow(/retry/i);
  expect(entries().filter(e => e.method === "initialize")).toHaveLength(1);
});
it("refuses repeated crashes until the session changes", async () => {
  session.config = { trace, mode: "crash-start" };
  for (const wait of [75, 150, 250]) {
    await expect(run()).rejects.toThrow(/acme.tools/);
    await new Promise(resolve => setTimeout(resolve, wait));
  }
  await expect(run()).rejects.toThrow(/repeatedly/);
  expect(entries().filter(e => e.method === "initialize")).toHaveLength(3);
});
it("sends cancellation on timeout and abort, then survives late and duplicate replies", async () => {
  const first = await pid();
  await expect(run("late", { timeoutMs: 20 })).rejects.toThrow(/timed out/);
  const abort = new AbortController();
  const call = run("hang", { signal: abort.signal });
  await vi.waitFor(() => expect(entries().filter(e => e.method === "command.run")).toHaveLength(3));
  abort.abort();
  await expect(call).rejects.toThrow(/cancelled/);
  await run("duplicate");
  await new Promise(resolve => setTimeout(resolve, 125));
  expect(await pid()).toBe(first);
  expect(entries().filter(e => e.method === "$/cancel")).toHaveLength(2);
});
it("expires idle sessions, kills unresponsive children and clears their process group", async () => {
  pool = new PluginPool({ home, idleMs: 50, shutdownMs: 100 });
  session.config = { trace, mode: "ignore" };
  const first = await pid();
  const child = (await run("grandchild")).output as number;
  await vi.waitFor(() => expect(gone(first) && gone(child)).toBe(true), { timeout: 2000 });
  expect(entries().at(-1)).toMatchObject({ method: "shutdown" });
  expect(await pid()).not.toBe(first);
});

function packedPool() {
  const chunks = join(testPackageDir(), "chunks");
  const module = readdirSync(chunks).find(name => /^plugins-.*\.mjs$/.test(name))!;
  return pathToFileURL(join(chunks, module)).href;
}

it.each(["large-reply", "large-request", "provider.search", "overflow"])(
  "bounds validation time and heap in a packed host receiving %s", name => {
    const host = spawnSync(process.execPath, ["--max-old-space-size=64", "test/fixtures/plugins/limited-host.mjs",
      packedPool(), JSON.stringify(session), name, "--db", join(home, "scratch.db")], {
      env: { STAPLE_HOME: home, HOME: home, PATH: process.env.PATH }, timeout: 5000, encoding: "utf8",
    });
    expect(host.status, host.stderr).toBe(0);
    expect(Number(host.stdout)).toBeGreaterThan(0);
    expect(Number(host.stdout)).toBeLessThan(1000);
  }, 8000);

it.each(["crash", "noise", "crash-start"])("reports %s before a short-lived host exits", name => {
  session.config = { trace, mode: name };
  const source = `
    const { PluginPool } = await import(${JSON.stringify(packedPool())});
    const pool = new PluginPool({ home: process.env.STAPLE_HOME });
    try {
      await pool.request({ ...${JSON.stringify(session)}, isActive: () => true }, "command.run", ${JSON.stringify(command(name))});
    } catch (error) {
      await pool.dispose();
      console.error(error.message);
      process.exitCode = 2;
    }
  `;
  const host = spawnSync(process.execPath, ["--input-type=module", "-e", source, "--", "--db", join(home, "scratch.db")], {
    cwd: home, env: { STAPLE_HOME: home, HOME: home, PATH: process.env.PATH }, timeout: 3500, encoding: "utf8",
  });
  expect(host.status, host.stderr).toBe(2);
  expect(host.stderr).toMatch(/Plugin acme.tools: (invalid protocol output|the process stopped)/);
  expect(host.stderr).not.toContain("unsettled");
  expect(gone(entries()[0].pid)).toBe(true);
});

it.each(["natural", "uncaught", "SIGTERM", "SIGKILL", "handled"])("launches from the package and leaves no child after %s host exit", async exit => {
  const source = [
    'const { PluginPool } = await import(' + JSON.stringify(packedPool()) + ');',
    'const pool = new PluginPool({ home: process.env.STAPLE_HOME });',
    'const result = await pool.request({ ...' + JSON.stringify(session) + ', isActive: () => true }, "command.run", ' +
      JSON.stringify(command("good")) + ');',
    'console.log(result.output.pid);',
    exit === "handled" ? 'setInterval(() => {}, 1000); process.once("SIGTERM", async () => { await pool.dispose(); process.exit(0); }); process.kill(process.pid, "SIGTERM");' :
    exit === "uncaught" ? 'throw Error("fixture exception");' :
      exit === "natural" ? '' : 'setInterval(() => {}, 1000); process.kill(process.pid, ' + JSON.stringify(exit) + ');',
  ].join("\n");
  const host = spawn(process.execPath, ["--input-type=module", "-e", source, "--", "--db", join(home, "scratch.db")], {
    cwd: home, env: { STAPLE_HOME: home, HOME: home, PATH: process.env.PATH }, timeout: 3500, killSignal: "SIGKILL",
  });
  let stdout = "", stderr = "";
  host.stdout.on("data", data => { stdout += data; });
  host.stderr.on("data", data => { stderr += data; });
  const [code, signal] = await once(host, "close");
  expect(entries()[0]?.pid, stderr).toBe(Number(stdout));
  if (exit.startsWith("SIG")) expect(signal).toBe(exit);
  else expect(code).toBe(exit === "uncaught" ? 1 : 0);
  if (exit === "handled") expect(entries().at(-1)).toMatchObject({ clean: true });
  await vi.waitFor(() => expect(gone(Number(stdout))).toBe(true), { timeout: 2000 });
  if (exit === "SIGKILL") expect(entries().at(-1)).toMatchObject({ eof: true });
}, 10_000);

it("cancels a waiting caller immediately while another shares its handshake", async () => {
  session.config = { trace, mode: "slow" };
  const ctrl = new AbortController();
  const first = run("good", { signal: ctrl.signal }).catch(e => e.message);
  const second = run();
  ctrl.abort();
  const quick = await Promise.race([first, new Promise(resolve => setTimeout(() => resolve("late"), 100))]);
  await second;
  expect(quick).toMatch(/cancelled/);
  expect(entries().filter(e => e.method === "command.run")).toHaveLength(1);
});

it("stops an abandoned startup immediately and unregisters the host hooks", async () => {
  const hooks = () => ["exit", "SIGINT", "SIGTERM", "SIGHUP"].map(name => process.listenerCount(name));
  const before = hooks();
  session.config = { trace, mode: "never" };
  const ctrl = new AbortController();
  const pending = run("good", { signal: ctrl.signal });
  await vi.waitFor(() => expect(entries()[0]?.method).toBe("initialize"));
  const child = entries()[0].pid;
  ctrl.abort();
  await expect(pending).rejects.toThrow(/cancelled/);
  await vi.waitFor(() => expect(gone(child)).toBe(true), { timeout: 350 });
  expect(hooks()).toEqual(before);
  expect(entries().map(e => e.method)).toEqual(["initialize"]);
});
it("rechecks compatibility when a different host opens an installed tree", async () => {
  chmodSync(join(artifact, "staple-plugin.json"), 0o600);
  writeFileSync(join(artifact, "staple-plugin.json"), JSON.stringify({ ...manifest, api: { min: "2.0" } }));
  const digest = hashPluginTree(artifact);
  const paths = pluginPaths(home);
  renameSync(artifact, join(paths.artifacts, id, digest));
  const file = join(paths.installed, id + ".json");
  const pointer = JSON.parse(readFileSync(file, "utf8"));
  pointer.active.digest = session.digest = digest;
  writeFileSync(file, JSON.stringify(pointer));
  await expect(run()).rejects.toMatchObject({ code: "protocol_unsupported", message: expect.stringMatching(/acme.tools.*2.0/) });
  expect(entries()).toHaveLength(0);
});
it.each(["tool.cmd", "TOOL.BAT"])("refuses a Windows batch entrypoint %s before execution", async command => {
  await expect(install({ type: "command", command, args: [] })).rejects.toThrow(/executable/);
  expect(entries()).toHaveLength(0);
});
it("allows one delivery at a time per subscription while independent subscriptions proceed", async () => {
  const event = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/events.json", "utf8"))[0].input;
  const deliver = (name: string) => pool.request(session, "event.deliver", { name, event, invocationId: String(++sequence) });
  const first = deliver("notify");
  const second = deliver("notify");
  const other = deliver("independent");
  const result = await Promise.allSettled([first, second, other]);
  expect(result).toMatchObject([{ status: "fulfilled" }, { status: "rejected", reason: { code: "conflict" } }, { status: "fulfilled" }]);
  expect(entries().filter(e => e.method === "event.deliver")).toHaveLength(2);
  await deliver("notify");
});

it("opens one trial after five minutes and clears the crash count on success", async () => {
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    session.config = { trace, mode: "three" };
    for (const pause of [100, 200, 299999]) {
      await expect(run()).rejects.toThrow(/acme.tools/);
      now += pause;
    }
    const error = await run().catch(e => e);
    expect(error.message).toContain(new Date(now + 1).toISOString());
    expect(error.message).toContain("acme.tools.log");
    writeFileSync(trace + ".ok", "");
    now++;
    const calls = await Promise.allSettled([run(), run()]);
    expect(calls.map(c => c.status)).toEqual(["fulfilled", "rejected"]);
    await run();
    expect(entries().filter(e => e.method === "initialize")).toHaveLength(4);
  } finally { clock.mockRestore(); }
});

it("restores read-only modes when launching a previously writable artifact", async () => {
  chmodSync(artifact, 0o700);
  chmodSync(join(artifact, "main.mjs"), 0o600);
  await run();
  expect(statSync(artifact).mode & 0o777).toBe(0o500);
  expect(statSync(join(artifact, "main.mjs")).mode & 0o777).toBe(0o400);
});

it.skipIf(spawnSync("python3", ["--version"]).status !== 0)("imports a Python helper across launches without writing bytecode", async () => {
  removePluginTree(pluginPaths(home).root);
  writeFileSync(join(src, "helper.py"), "answer = 42");
  writeFileSync(join(src, "main.py"), `import helper, json, sys
for line in sys.stdin:
    call = json.loads(line)
    method = call["method"]
    result = {"version": "1.0"} if method == "initialize" else None if method == "shutdown" else {"output": helper.answer}
    print(json.dumps({"jsonrpc": "2.0", "id": call["id"], "result": result}), flush=True)
    if method == "shutdown": break
`);
  await install({ type: "command", command: "python3", args: ["main.py"] });
  for (let n = 0; n < 2; n++) {
    session.config = { n };
    expect((await run()).output).toBe(42);
    expect(existsSync(join(artifact, "__pycache__"))).toBe(false);
    expect(hashPluginTree(artifact)).toBe(session.digest);
  }
});
