import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cursorFile } from "../src/core/plugins/cursor.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import * as database from "../src/core/db.js";
import * as repository from "../src/core/repo-identity.js";
import { ensureDeviceId } from "../src/core/cloud/device.js";
import { watchPlugins, subscriptionStatus } from "../src/core/plugins/watch.js";
import { changeActivation, disablePlugin } from "../src/core/plugins/activation.js";
import { installPlugin, removePlugin } from "../src/core/plugins/install.js";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { initWorkspace } from "../src/core/workspace.js";
import { bareEnv } from "./fixtures/characterize-support.js";
import { directCliNodeArgs } from "./fixtures/test-bundles.js";

const id = "demo.events";
const ws = "orchard";
let home: string, workspace: ReturnType<typeof initWorkspace>;
let child: ChildProcess | undefined;
let output: string;
const trace = (plugin = id) => join(home, plugin + ".trace");
const log = (plugin = id) => existsSync(trace(plugin)) ? readFileSync(trace(plugin), "utf8") : "";
const wait = (probe: () => void) => vi.waitFor(probe, { timeout: 6000, interval: 40 });
const args = (...words: string[]) => directCliNodeArgs(["plugins", ...words, "--ws", ws, "--db", workspace.dbPath]);
const options = () => ({ cwd: home, env: bareEnv({ STAPLE_HOME: home, HOME: home }) });
const cli = (...words: string[]) => spawnSync(process.execPath, args(...words), { ...options(), encoding: "utf8", timeout: 4500 });
const status = () => JSON.parse(cli("subscriptions", "--json").stdout);
function start(...words: string[]) {
  output = "";
  child = spawn(process.execPath, args("watch", ...words), options());
  child.stdout!.on("data", bytes => { output += bytes; });
  child.stderr!.on("data", bytes => { output += bytes; });
  return wait(() => {
    expect(child?.exitCode, output).toBeNull();
    expect(output).toMatch(/Watching|"started"/);
  });
}
async function stop(signal: NodeJS.Signals = "SIGINT") {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill(signal);
    await exit;
  }
  child = undefined;
}
const enable = (plugin = id) => changeActivation(plugin, { home, store: workspace.store, action: "enable",
  config: { trace: trace(plugin) }, grantRequested: true, confirm: () => true });
async function install(names: string[], plugin = id, version = "1.0.0") {
  const dir = join(home, plugin + version);
  mkdirSync(dir);
  copyFileSync("test/fixtures/plugins/events.mjs", join(dir, "main.mjs"));
  writeFileSync(join(dir, "staple-plugin.json"), JSON.stringify({
    manifestVersion: 1, id: plugin, name: "Events", version, description: "Example", license: "MIT",
    api: { min: "1.0" }, runtime: { type: "node", minVersion: "22.5.0" }, entrypoint: { type: "node", path: "main.mjs" },
    capabilities: [{ name: "comment.add", reason: "Add a note" }],
    contributes: { events: names.map(name => ({ name, description: "Watch local changes",
      events: ["task.created", "task.statusChanged", "task.completed", "comment.added"] })) },
    config: [{ key: "trace", label: "Trace", type: "string" }],
  }));
  await installPlugin(dir, { home, confirm: () => true });
  await enable(plugin);
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "events-"));
  vi.stubEnv("STAPLE_HOME", home);
  workspace = initWorkspace({ global: true, slug: ws });
  workspace.store.createIssue({ title: "Earlier" });
});
afterEach(async () => {
  await stop("SIGKILL");
  workspace.store.db.close();
  vi.unstubAllEnvs();
  removePluginTree(home);
});

it("locks the workspace and delivers in order while a sibling waits and another plugin crashes", async () => {
  await install(["slow", "notify"]);
  await install(["crash"], "demo.crashes");
  await start("--json");
  const other = cli("watch", "--plugin", id);
  expect(other.status).not.toBe(0);
  expect(other.stderr).toContain(String(child!.pid));
  const ticket = workspace.store.createIssue({ title: "Private title" });
  workspace.store.updateIssue(ticket.id, { status: "done" });
  await wait(() => expect(output).toContain("task.completed"));
  await wait(() => expect(output).toContain('"failed"'));
  expect(log().match(/slow task/g)).toHaveLength(1);
  expect(log().match(/notify task\.\w+/g)).toEqual(["notify task.created", "notify task.statusChanged", "notify task.completed"]);
  expect(workspace.store.getIssue(ticket.id).status).toBe("done");
  expect(workspace.store.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()).toMatchObject({ busy: 0 });
  await stop("SIGTERM");
  expect(output).not.toContain("Private");
  expect(output.trim().split("\n").map(line => JSON.parse(line).type)).toContain("stopped");
  expect(status()).toEqual(expect.arrayContaining([expect.objectContaining({ subscription: id + "/notify", lag: 0, failures: 0 }),
    expect.objectContaining({ subscription: id + "/slow", failures: 0, lag: expect.any(Number) })]));
}, 15000);

it("survives SIGKILL after comment.add, takes over and acknowledges without duplicating the comment", async () => {
  await install(["comment"]);
  await start();
  const ticket = workspace.store.createIssue({ title: "One note" });
  await wait(() => expect(log()).toContain("written"));
  await stop("SIGKILL");
  writeFileSync(trace() + ".ack", "");
  await start();
  await wait(() => expect(output).toContain("Delivered"));
  await stop();
  expect(log().match(/written/g)).toHaveLength(2);
  expect(workspace.store.listComments(ticket.id)).toHaveLength(1);
  expect(output).toContain("Stopped");
}, 15000);

it("does not count a delivery cut short by disabling the plugin as a failure", async () => {
  await install(["comment"]);
  await start("--json");
  workspace.store.createIssue({ title: "Interrupted" });
  await wait(() => expect(log()).toContain("written"));
  await disablePlugin(id, workspace.store, home);
  await wait(() => expect(output).toContain('"inactive"'));
  await stop();
  expect(output).not.toMatch(/"failed"|"delivered"/);
  expect(cursorFile(workspaceKey(workspace.store), id, "comment").read()).toMatchObject({ failures: 0, paused: false });
});

it("limits a delivery to five writes and suppresses plugin comments across plugins", async () => {
  await install(["budget"]);
  await install(["notify"], "demo.observer");
  await start();
  const ticket = workspace.store.createIssue({ title: "Five" });
  await wait(() => expect(log()).toContain("denied"));
  await wait(() => expect(log("demo.observer")).toContain("task.created"));
  workspace.store.createIssue({ title: "Marker" });
  await wait(() => expect(log("demo.observer").match(/task.created/g)).toHaveLength(2));
  expect(workspace.store.listComments(ticket.id)).toHaveLength(5);
  expect(log("demo.observer") + log()).not.toContain("comment.added");
}, 15000);

it("requires a named replay, reports lag, retries, skips one event and resets to head", async () => {
  await install(["fail", "notify"]);
  expect(cli("watch", "--replay-from", "1").status).toBe(2);
  await start("--subscription", id + "/fail", "--replay-from", "1");
  await wait(() => expect(output).toContain("Failed"));
  expect(output).toMatch(/twice/);
  expect(output).not.toContain("Private");
  await stop();
  const [failed] = status();
  expect(failed).toMatchObject({ failures: 1, state: "waiting" });
  expect(failed.lag).toBeGreaterThan(0);
  const control = (verb: string) => cli("subscriptions", verb, id + "/fail");
  expect(control("retry").stdout).toContain("Retry");
  expect(control("skip").stdout).toContain("Skipped");
  expect(control("reset").stdout).toMatch(/twice/);
  expect(status()[0]).toMatchObject({ failures: 0, lag: 0 });
  expect(log()).not.toContain("notify");
}, 15000);

it("discovers activation changes and keeps positions through disable and program replacement", async () => {
  await start();
  await install(["notify"]);
  await wait(() => expect(output).toContain(id + "/notify"));
  workspace.store.createIssue({ title: "Before" });
  await wait(() => expect(output).toContain("Delivered"));
  await disablePlugin(id, workspace.store);
  await wait(() => expect(output).toContain("Inactive"));
  workspace.store.createIssue({ title: "During" });
  await removePlugin(id, { home, confirm: () => true });
  await install(["notify"], id, "2.0.0");
  await wait(() => expect(log().match(/notify task.created/g)).toHaveLength(2));
  expect(log().match(/start /g)).toHaveLength(2);
}, 18000);

it("backs off then pauses after five failures, and a live skip resumes the subscription", async () => {
  await install(["fail"]);
  const delays: number[] = [];
  let paused = false;
  const control = new AbortController();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const watching = watchPlugins(workspace.store, {
      signal: control.signal,
      pollIntervalMs: 40,
      refreshIntervalMs: 100,
      report(notice) {
        if (notice.type === "failed") {
          delays.push(notice.nextAttempt! - Date.now());
          vi.setSystemTime(notice.nextAttempt!);
        } else if (notice.type === "paused") {
          paused = true;
        }
      },
    });
    try {
      await wait(() => expect(subscriptionStatus(workspace.store)[0]?.state).toBe("ready"));
      workspace.store.createIssue({ title: "Retry" });
      await wait(() => expect(delays.length).toBeGreaterThanOrEqual(1));
      await wait(() => expect(paused).toBe(true));
      expect(delays).toEqual([1000, 2000, 4000, 8000]);
      expect(log().match(/fail task/g)).toHaveLength(5);
      expect(subscriptionStatus(workspace.store)[0]).toMatchObject({ failures: 5, state: "paused" });
    } finally {
      control.abort();
      await watching;
    }
  } finally {
    vi.useRealTimers();
  }
  // Verify the real CLI watcher surfaces the paused notice with retry/skip guidance and resumes live on skip.
  await start();
  await wait(() => expect(output).toContain("Paused"));
  expect(output).toMatch(/retry .*skip /);
  expect(subscriptionStatus(workspace.store)[0]).toMatchObject({ failures: 5, state: "paused" });
  expect(cli("subscriptions", "skip", id + "/fail").status).toBe(0);
  workspace.store.createIssue({ title: "Continue" });
  await wait(() => expect(log().match(/fail task/g)).toHaveLength(6));
}, 15000);

it("detects a connection while idle, preserves the cursor and requires an explicit reset", async () => {
  await install(["notify"]);
  await start();
  const before = subscriptionStatus(workspace.store)[0]!.position;
  const exit = once(child!, "exit");
  ensureDeviceId(home);
  await exit;
  expect(child!.exitCode).not.toBe(0);
  expect(output).toMatch(/device changed/);
  expect(subscriptionStatus(workspace.store)[0]).toMatchObject({ state: "mismatch", position: before });
  expect(cli("subscriptions", "retry", id + "/notify").status).not.toBe(0);
  expect(cli("subscriptions", "reset", id + "/notify").status).toBe(0);
  expect(subscriptionStatus(workspace.store)[0]!.state).toBe("ready");
}, 10000);

it("does one version probe per idle tick and no workspace queries", async () => {
  await install(["notify"]);
  const probe = vi.spyOn(database, "dataVersion");
  const identity = vi.spyOn(repository, "readStoredRepositoryId");
  const control = new AbortController();
  const watching = watchPlugins(workspace.store, { signal: control.signal, pollIntervalMs: 100, report() {} });
  try {
    probe.mockClear();
    identity.mockClear();
    await new Promise(resolve => setTimeout(resolve, 260));
    expect(probe.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(probe.mock.calls.length).toBeLessThanOrEqual(3);
    expect(identity).not.toHaveBeenCalled();
  } finally {
    control.abort();
    await watching;
    vi.restoreAllMocks();
  }
});

it("waits out a crashed process cooldown without spending more delivery attempts", async () => {
  await install(["crash"]);
  const control = new AbortController();
  const attempts: number[] = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const watching = watchPlugins(workspace.store, { signal: control.signal, subscription: id + "/crash", replayFrom: 1,
      pollIntervalMs: 50,
      report(notice) {
        if (notice.type !== "failed") return;
        attempts.push(notice.nextAttempt! - Date.now());
        vi.setSystemTime(Date.now() + 10000);
      } });
    try {
      await wait(() => expect(attempts.length).toBe(3));
      await new Promise(resolve => setTimeout(resolve, 250));
      expect(attempts).toEqual([1000, 2000, 300000]);
      expect(log().match(/crash task/g)).toHaveLength(3);
      expect(subscriptionStatus(workspace.store)[0]).toMatchObject({ failures: 3, state: "waiting" });
    } finally {
      control.abort();
      await watching;
    }
  } finally { vi.useRealTimers(); }
}, 15000);

it("stops draining a replay while its output pipe is full and resumes without losing rows", async () => {
  await install(["notify"]);
  for (let index = 0; index < 4; ++index) workspace.store.createIssue({ title: "Queued " + index });
  const control = new AbortController();
  let blocked = true;
  const delivered: string[] = [];
  const watching = watchPlugins(workspace.store, { signal: control.signal, subscription: id + "/notify", replayFrom: 1,
    pollIntervalMs: 50,
    outputBlocked: () => blocked && delivered.length > 0,
    report(notice) { if (notice.type === "delivered") delivered.push(notice.identifier!); } });
  try {
    await wait(() => expect(delivered.length).toBeGreaterThan(0));
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(delivered).toHaveLength(1);
    blocked = false;
    await wait(() => expect(delivered).toHaveLength(5));
    expect(new Set(delivered).size).toBe(5);
  } finally {
    control.abort();
    await watching;
  }
});

it("rejects a changed event key before resuming and never starts a plugin on a stale cursor", async () => {
  await install(["notify"]);
  await start();
  await stop();
  const position = cursorFile(workspaceKey(workspace.store), id, "notify");
  position.save({ ...position.read()!, dedupKey: "another-database" });
  workspace.store.createIssue({ title: "After restore" });
  const run = cli("watch");
  expect(run.status).not.toBe(0);
  expect(run.stderr).toMatch(/key.*reset/);
  expect(log()).toBe("");
  expect(position.read()!.dedupKey).toBe("another-database");
}, 10000);

it("reports missing approvals once and keeps only the approved backlog across re-enable", async () => {
  await install(["notify", "extra"]);
  const file = join(pluginPaths().workspaces, workspaceKey(workspace.store), id + ".json");
  const activation = JSON.parse(readFileSync(file, "utf8"));
  activation.subscriptions = [{ name: "notify", events: ["task.statusChanged"] }];
  writeFileSync(file, JSON.stringify(activation));
  const command = "staple plugins enable " + id + " --ws " + ws;
  await start();
  expect(output).toContain(command);
  expect(output).toContain("task.completed");
  const issue = workspace.store.createIssue({ title: "No create approval" });
  await new Promise(resolve => setTimeout(resolve, 1250));
  expect(log()).toBe("");
  expect(output.split(command)).toHaveLength(3);
  expect(output).not.toMatch(/Failed|Paused/);
  expect(subscriptionStatus(workspace.store)).toMatchObject([
    { subscription: id + "/notify", unapproved: ["task.created", "task.completed", "comment.added"], command, failures: 0 },
    { subscription: id + "/extra", state: "not approved", command, failures: 0 },
  ]);
  expect(cli("subscriptions").stdout).toContain(command);
  await stop();

  // No watcher is running to advance either cursor past these rows.
  const old = workspace.store.createIssue({ title: "Still private" });
  workspace.store.updateIssue(old.id, { status: "done" });
  await enable();
  await start("--json");
  await wait(() => expect(log()).toContain("notify task.statusChanged " + old.identifier));
  workspace.store.updateIssue(issue.id, { status: "done" });
  await wait(() => expect(log()).toContain("extra task.completed " + issue.identifier));
  await wait(() => expect(log()).toContain("notify task.completed " + issue.identifier));
  expect(log()).not.toContain("task.created");
  expect(log()).not.toContain("task.completed " + old.identifier);
  expect(log()).not.toContain("extra task.statusChanged " + old.identifier);
  expect(output).not.toContain(command);
}, 15000);

it("waits for approval without launching and notices live enable on a named subscription", async () => {
  await install(["notify"]);
  const file = join(pluginPaths().workspaces, workspaceKey(workspace.store), id + ".json");
  const activation = JSON.parse(readFileSync(file, "utf8"));
  delete activation.subscriptions;
  writeFileSync(file, JSON.stringify(activation));
  await start("--subscription", id + "/notify", "--json");
  const notices = () => output.trim().split("\n").map(line => JSON.parse(line));
  expect(notices()).toContainEqual(expect.objectContaining({ type: "unapproved", subscription: id + "/notify",
    command: "staple plugins enable " + id + " --ws " + ws }));
  const old = workspace.store.createIssue({ title: "Unapproved" });
  await new Promise(resolve => setTimeout(resolve, 1200));
  expect(log()).toBe("");
  expect(notices().filter(n => n.type === "unapproved")).toHaveLength(1);
  await enable();
  await wait(() => expect(output).toContain('"active"'));
  const current = workspace.store.createIssue({ title: "Approved" });
  await wait(() => expect(log()).toContain("task.created " + current.identifier));
  expect(log()).not.toContain(old.identifier + " ");
}, 12000);

it("names the enable command once for a declared subscription with no activation", async () => {
  await install(["notify"]);
  await disablePlugin(id, workspace.store);
  const command = "staple plugins enable " + id + " --ws " + ws;
  await start();
  expect(output).toContain(command);
  expect(subscriptionStatus(workspace.store)[0]).toMatchObject({ state: "not enabled", command });
  workspace.store.createIssue({ title: "Disabled" });
  await install(["other"], "demo.other");
  await wait(() => expect(output).toContain("Active demo.other/other"));
  expect(output.split(command)).toHaveLength(2);
  expect(log()).toBe("");
}, 10000);

it("reports held and stale subscription locks, keeps watching siblings and takes over after owner exit", async () => {
  await install(["notify", "other"]);
  await start();
  await stop();
  const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  const path = join(pluginPaths().locks, "cursor-" + workspaceKey(workspace.store) + "." + id + ".notify.lock");
  const holder = { pid: owner.pid, host: hostname() };
  writeFileSync(path, JSON.stringify(holder));
  try {
    expect(subscriptionStatus(workspace.store)[0]!.lock).toEqual({ ...holder, stale: false });
    expect(cli("subscriptions").stdout).toContain("held by PID " + owner.pid + " on " + hostname());
    await start();
    const issue = workspace.store.createIssue({ title: "Held" });
    await wait(() => expect(log()).toContain("other task.created " + issue.identifier));
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(log()).not.toContain("notify task.created");
    expect(output.split("held by PID " + owner.pid + " on " + hostname())).toHaveLength(2);
    expect(output).not.toContain(home);
    const exit = once(owner, "exit");
    owner.kill();
    await exit;
    await wait(() => expect(log()).toContain("notify task.created " + issue.identifier));
    await stop();
    writeFileSync(path, JSON.stringify(holder));
    expect(subscriptionStatus(workspace.store)[0]!.lock).toEqual({ ...holder, stale: true });
    expect(cli("subscriptions").stdout).toContain("stale lock");
    expect(existsSync(path)).toBe(true);
  } finally { if (!owner.killed) owner.kill(); }
}, 15000);

it("reports a new lock once on an idle subscription in JSON without leaking its path", async () => {
  await install(["notify"]);
  await start("--json");
  const file = cursorFile(workspaceKey(workspace.store), id, "notify");
  const owner = file.lock();
  if (!("release" in owner)) throw Error("Cursor busy");
  try {
    await wait(() => expect(output).toContain('"held"'));
    await new Promise(resolve => setTimeout(resolve, 1150));
    const held = output.trim().split("\n").map(line => JSON.parse(line)).filter(n => n.type === "held");
    expect(held).toMatchObject([{ subscription: id + "/notify", pid: process.pid, host: hostname() }]);
    expect(output).not.toContain(home);
  } finally { owner.release(); }
}, 10000);

it.each(["moved", "replaced"])("stops an idle watcher when the database is %s without a version change", async action => {
  await install(["notify"]);
  const replacement = initWorkspace({ global: true, slug: "replacement" });
  replacement.store.createIssue({ title: "Never deliver" });
  replacement.store.db.close();
  await start();
  renameSync(workspace.dbPath, workspace.dbPath + ".old");
  if (action === "replaced") renameSync(replacement.dbPath, workspace.dbPath);
  await vi.waitFor(() => expect(child!.exitCode).not.toBeNull(), { interval: 50, timeout: 2200 });
  expect(child!.exitCode).not.toBe(0);
  expect(output).toContain("The workspace or device changed. Check staple plugins subscriptions --ws orchard.");
  expect(output).not.toContain(home);
  expect(log()).toBe("");
}, 8000);
