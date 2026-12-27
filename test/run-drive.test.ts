/**
 * `staple run drive`, driven for real: the CLI as a child process over a scratch workspace
 * with the real store and migrations, and a fake headless agent
 * (`test/fixtures/run-drive/fake-agent.mjs`) as the provider. Never an LLM.
 *
 *   - Three tickets end to end: a fresh session per ticket, each with its brief, the run's
 *     actor and this workspace pinned in its environment, logs under the run directory.
 *   - Outcomes: a non-zero exit, a clean exit that leaves the ticket held, and a timeout
 *     are each failed with the reason; two in a row stop the run (failure_streak), exit 0.
 *   - `run stop` from another process ends a session mid-ticket: the session's whole
 *     process group dies, the ticket is released and recorded failed (stopped_by_human),
 *     the driver exits 0 and detaches. `run status` shows the driver while it is attached.
 *   - A wait sleeps and asks again; a stop during the wait ends the driver.
 *   - The provider rows, the custom template's quoting, --dry-run, and the refusals.
 *   - The driver's code runs no git and names no merge; the brief forbids merging and puts
 *     the adversarial review before the finish.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBrief } from "../src/core/run-brief.js";
import { DRIVE_PROVIDERS, PLACEHOLDERS, type DriveEvent, type DriveOptions, type PlaceholderValues, drive, sessionCommand } from "../src/core/run-driver.js";
import { mainLineGuardGap, mainLineMoves, mainLineSnapshot } from "../src/core/main-line-guard.js";
import { openWorkspace } from "../src/core/open.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { REPO_ROOT, bareEnv, removeDir, runCliAtAsync, tempDir } from "./fixtures/characterize-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { startMcpClient, toolPayload } from "./fixtures/contract-support.js";

const FAKE = join(REPO_ROOT, "test/fixtures/run-drive/fake-agent.mjs");
const ACTOR = "drive-bot";
let home: string;
const cleanup: string[] = [];
/** Drivers started in the background: a failing test must not leave one running. */
const drivers: Array<{ child: ChildProcess; out: () => string }> = [];

beforeAll(() => {
  home = tempDir("run-drive-home");
});

afterAll(() => {
  // tsx runs the driver as its own child, and the driver's sessions lead their own groups:
  // kill each by the pids the driver reported, not only the wrapper.
  for (const { child, out } of drivers) {
    for (const event of lines(out())) {
      for (const pid of [event.event === "attached" ? Number(event.pid) : null, event.event === "session_started" ? -Number(event.pid) : null]) {
        if (pid === null) continue;
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      }
    }
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  for (const dir of cleanup) removeDir(dir);
  removeDir(home);
});

function env(agent = ACTOR): Record<string, string> {
  return { STAPLE_HOME: home, HOME: home, STAPLE_AGENT: agent };
}

async function cli(cwd: string, args: string[], agent = ACTOR, timeoutMs = 60_000) {
  return runCliAtAsync(cwd, args, env(agent), timeoutMs);
}

function lines(stdout: string): Array<Record<string, unknown>> {
  return stdout
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** A scratch workspace in its own directory, with `titles` as tickets. */
async function workspace(titles: string[], prepare: (store: WorkspaceStore) => void = () => {}): Promise<{ dir: string; refs: string[] }> {
  const dir = tempDir("run-drive-ws");
  cleanup.push(dir);
  const prevHome = process.env.STAPLE_HOME;
  process.env.STAPLE_HOME = home;
  try {
    const ws = initWorkspace({ dir });
    try {
      prepare(ws.store);
      const refs = titles.map((title) => ws.store.createIssue({ title }).identifier);
      return { dir, refs };
    } finally {
      ws.store.db.close();
    }
  } finally {
    if (prevHome === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = prevHome;
  }
}

function fake(mode: string): string[] {
  return ["--agent", "custom", "--command", `${process.execPath} ${FAKE} ${mode} {ref} {brief_file}`];
}

async function runOf(dir: string, id: string): Promise<{ run: Record<string, any>; driver: Record<string, any> | null }> {
  const status = await cli(dir, ["run", "status", id, "--json"]);
  expect(status.status, status.stderr).toBe(0);
  return JSON.parse(status.stdout) as { run: Record<string, any>; driver: Record<string, any> | null };
}

async function showIssue(dir: string, ref: string): Promise<Record<string, any>> {
  const shown = await cli(dir, ["show", ref, "--json"]);
  return (JSON.parse(shown.stdout) as { issue: Record<string, any> }).issue;
}

/** The one file in `dir` named `<prefix>-<instant>.<suffix>`. */
function sessionFile(dir: string, prefix: string, suffix: string): string {
  const found = readdirSync(dir).filter((name) => name.startsWith(`${prefix}-`) && name.endsWith(suffix));
  expect(found, `${prefix}*${suffix} in ${dir}`).toHaveLength(1);
  return join(dir, found[0]!);
}

/** `run drive` as a background child, its stdout collected. */
function startDriver(dir: string, args: string[]): { child: ChildProcess; out: () => string; err: () => string; exited: Promise<number | null> } {
  const child = spawn(process.execPath, cliNodeArgs(["run", "drive", ...args, "--json"]), {
    cwd: dir,
    env: bareEnv(env()),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  drivers.push({ child, out: () => stdout });
  child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return { child, out: () => stdout, err: () => stderr, exited };
}

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !check() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
}

function readPids(dir: string, ref: string): { session: number; grandchild: number } {
  return JSON.parse(readFileSync(join(dir, `${ref}.pids`), "utf8")) as { session: number; grandchild: number };
}

/** The process group `pid` belongs to, from `ps` (Node has no getpgid). */
function pgidOf(pid: number): number {
  return Number(spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("run drive, end to end", () => {
  it("drives three tickets with a fresh session each, then stops on the budget", async () => {
    const { dir, refs } = await workspace(["create a.txt", "create b.txt", "create c.txt"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", "--max-tickets", "3", ...fake("review"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    const attached = events[0]!;
    expect(attached).toMatchObject({ event: "attached", agent: "custom", pid: expect.any(Number) });
    const runId = String(attached.runId);
    expect(events.filter((e) => e.event === "take").map((e) => e.ref)).toEqual(refs);
    const ended = events.filter((e) => e.event === "session_ended");
    expect(ended).toHaveLength(3);
    for (const session of ended) expect(session).toMatchObject({ ended: "exited", exitCode: 0, outcome: null });
    // Three different session processes: a fresh session per ticket.
    expect(new Set(events.filter((e) => e.event === "session_started").map((e) => e.pid)).size).toBe(3);
    expect(events.at(-1)).toMatchObject({ event: "stop", reason: "budget", recorded: { ref: refs[2], outcome: "done" } });

    for (const ref of refs) expect(readFileSync(join(dir, `${ref}.txt`), "utf8")).toBe(`${ref}\n`);
    const { run, driver } = await runOf(dir, runId);
    expect(run.tickets.map((t: { outcome: string }) => t.outcome)).toEqual(["done", "done", "done"]);
    expect(driver).toBeNull(); // detached on exit

    const logDir = join(dir, ".staple", "runs", runId);
    expect(String(attached.logDir)).toBe(logDir);
    expect(readFileSync(join(dir, ".staple", "runs", ".gitignore"), "utf8")).toMatch(/^\*$/m);
    const first = JSON.parse(readFileSync(sessionFile(logDir, `001-${refs[0]}`, ".stdout.log"), "utf8").split("\n")[0]!) as Record<string, any>;
    expect(first).toMatchObject({
      ref: refs[0],
      briefExists: true,
      cwd: dir,
      env: { STAPLE_AGENT: ACTOR, STAPLE_DB: join(dir, ".staple", "staple.db"), STAPLE_RUN: runId, STAPLE_RUN_TICKET: refs[0] },
    });
    expect(readFileSync(sessionFile(logDir, `002-${refs[1]}`, ".brief.md"), "utf8")).toContain(`ONE ticket, ${refs[1]}`);
  }, 120_000);
});

describe("run drive and instructions", () => {
  it("stores --instructions on the run it starts, and briefs each session with every instruction the ticket is worked under", async () => {
    const { dir } = await workspace([]);
    const epic = JSON.parse((await cli(dir, ["new", "Epic", "--kind", "epic", "--json"], "vp")).stdout) as { identifier: string };
    const child = JSON.parse((await cli(dir, ["new", "create i.txt", "--parent", epic.identifier, "--json"], "vp")).stdout) as { identifier: string };
    const rules = join(dir, "epic-rules.md");
    writeFileSync(rules, "Every PR is stacked on the last.\n");
    expect((await cli(dir, ["doc", epic.identifier, "rules", "--put", rules, "--instructions", "--json"], "vp")).status).toBe(0);
    const gates = join(dir, "gates.md");
    writeFileSync(gates, "Run the gates before handing on.\n");

    // Started by a person under STAPLE_LABS: the override is theirs, not the session's.
    const drove = await runCliAtAsync(dir, ["run", "drive", "--scope", epic.identifier, "--max-tickets", "1", "--instructions", gates, ...fake("review"), "--poll", "0.2", "--json"], { ...env(), STAPLE_LABS: "someExperiment=on" }, 60_000);
    expect(drove.status, drove.stderr).toBe(0);
    const runId = String(lines(drove.stdout)[0]!.runId);
    const { run } = await runOf(dir, runId);
    expect(run.instructions).toEqual([{ key: "gates", body: "Run the gates before handing on.\n" }]);

    const logDir = join(dir, ".staple", "runs", runId);
    const brief = readFileSync(sessionFile(logDir, `001-${child.identifier}`, ".brief.md"), "utf8");
    expect(brief).toContain("## Instructions for this ticket");
    expect(brief).toContain(`### rules (parent ${epic.identifier}, r1)`);
    expect(brief).toContain("Every PR is stacked on the last.");
    expect(brief).toContain(`### gates (run ${runId.slice(0, 8)})`);
    // Stored on the run, not appended a second time as this driver's own text.
    expect(brief).not.toContain("## This repository's instructions");

    const file = sessionFile(logDir, `001-${child.identifier}`, ".instructions.json");
    const written = JSON.parse(readFileSync(file, "utf8")) as { ref: string; instructions: Array<{ key: string }> };
    expect(written.ref).toBe(child.identifier);
    expect(written.instructions.map((entry) => entry.key)).toEqual(["rules", "gates"]);
    const session = JSON.parse(readFileSync(sessionFile(logDir, `001-${child.identifier}`, ".stdout.log"), "utf8").split("\n")[0]!) as { env: Record<string, string> };
    expect(session.env.STAPLE_RUN_INSTRUCTIONS).toBe(file);
    expect(session.env).not.toHaveProperty("STAPLE_LABS");
  }, 120_000);
});

describe("run drive outcomes", () => {
  it("a non-zero exit is failed with the exit code; the retry fails too and the run stops on the streak", async () => {
    const { dir, refs } = await workspace(["breaks"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("fail"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    expect(events.filter((e) => e.event === "session_ended").map((e) => [e.exitCode, e.outcome, e.reason])).toEqual([
      [3, "failed", "session exited 3"],
      [3, "failed", "session exited 3"],
    ]);
    expect(events.at(-1)).toMatchObject({ event: "stop", reason: "failure_streak" });
    expect((await showIssue(dir, refs[0]!)).checkoutAgent).toBeNull(); // released, back in the queue
  }, 60_000);

  it("a clean exit that leaves the ticket held is failed, not resumed forever", async () => {
    const { dir } = await workspace(["idles"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("idle"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    const ended = events.filter((e) => e.event === "session_ended");
    expect(ended).toHaveLength(2);
    expect(String(ended[0]!.reason)).toMatch(/^session exited 0 but left .+ and still held$/);
    expect(events.at(-1)).toMatchObject({ event: "stop", reason: "failure_streak" });
  }, 60_000);

  it("a ticket handed on without its review comment is failed as no_review", async () => {
    const { dir } = await workspace(["skips review"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("unreviewed"), "--max-tickets", "1", "--retry-after", "0.2", "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    const ended = events.filter((e) => e.event === "session_ended");
    expect(ended[0]).toMatchObject({ outcome: "failed" });
    expect(String(ended[0]!.reason)).toMatch(/^no_review: .*staple flow review/);
  }, 60_000);

  it("a recorded review counts as its review comment does", async () => {
    const { dir } = await workspace(["records its review"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("recorded"), "--max-tickets", "1", "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    expect(lines(drove.stdout).find((e) => e.event === "session_ended")).toMatchObject({ outcome: null, reason: null });
  }, 60_000);

  it("a review the session retracted is no review", async () => {
    const { dir, refs } = await workspace(["takes its review back"], (store) => store.setSetting("labs.retraction", true, "sam", { via: "settings" }));
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("retracted"), "--max-tickets", "1", "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const shown = JSON.parse((await cli(dir, ["show", refs[0]!, "--retracted", "--json"])).stdout) as { retracted: { comments: Array<{ body: string }> } };
    expect(shown.retracted.comments.map((comment) => comment.body)).toContain(`review: reproduced ${refs[0]}.txt; nothing found`);
    const ended = lines(drove.stdout).find((e) => e.event === "session_ended");
    expect(String(ended!.reason)).toMatch(/^no_review: /);
  }, 60_000);

  it("a reviewed ticket without a current worklog fails instead of counting as handed on", async () => {
    const { dir } = await workspace(["skips checkpoint"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("uncheckpointed"), "--max-tickets", "1", "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const ended = lines(drove.stdout).find((e) => e.event === "session_ended");
    expect(ended).toMatchObject({ outcome: "failed" });
    expect(String(ended!.reason)).toMatch(/^no_worklog: /);
  }, 60_000);

  it("the review is found however many comments came before the session", async () => {
    const { dir, refs } = await workspace(["long history"]);
    const opened = openWorkspace(join(dir, ".staple", "staple.db"));
    try {
      opened.store.journaled(() => {
        for (let i = 0; i < 1001; i++) opened.store.addComment(refs[0]!, `note ${i}`, "vp");
      });
    } finally {
      opened.store.db.close();
    }
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", "--max-tickets", "1", ...fake("review"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    expect(lines(drove.stdout).find((e) => e.event === "session_ended")).toMatchObject({ outcome: null, reason: null });
  }, 60_000);

  it("a session past --ticket-timeout is ended and failed", async () => {
    const { dir, refs } = await workspace(["hangs"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("sleep"), "--ticket-timeout", "1s", "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    const ended = events.filter((e) => e.event === "session_ended");
    expect(ended.map((e) => [e.ended, e.outcome])).toEqual([
      ["timeout", "failed"],
      ["timeout", "failed"],
    ]);
    expect(String(ended[0]!.reason)).toContain("timed out");
    const pids = JSON.parse(readFileSync(join(dir, `${refs[0]}.pids`), "utf8")) as { session: number; grandchild: number };
    expect(alive(pids.session)).toBe(false);
    expect(alive(pids.grandchild)).toBe(false);
  }, 60_000);
});

describe("run stop mid-ticket", () => {
  it("kills the session's process group, releases the ticket as failed stopped_by_human, and the driver exits 0", async () => {
    const { dir, refs } = await workspace(["long job"]);
    const { out, err, exited } = startDriver(dir, ["--scope", "queue", ...fake("sleep"), "--poll", "0.2"]);

    const pidsFile = join(dir, `${refs[0]}.pids`);
    for (let i = 0; i < 150 && !existsSync(pidsFile); i++) await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(pidsFile), err()).toBe(true);
    const pids = JSON.parse(readFileSync(pidsFile, "utf8")) as { session: number; grandchild: number };
    const runId = String(lines(out())[0]!.runId);
    const driverPid = Number(lines(out())[0]!.pid); // the node process tsx starts, not tsx itself

    // While the session works, run status shows the driver attached, on this ticket.
    const during = await runOf(dir, runId);
    expect(during.driver).toMatchObject({ pid: driverPid, alive: true, agent: "custom", ticket: refs[0], sessionPid: expect.any(Number) });

    // run_status over MCP answers the same driver.
    const mcp = await startMcpClient({ home, cwd: dir, agent: ACTOR });
    try {
      const result = await mcp.call("run_status", { run_id: runId });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      expect((toolPayload(result) as { runs: Array<{ driver: unknown }> }).runs[0]!.driver).toMatchObject({
        pid: driverPid,
        host: during.driver!.host,
        alive: true,
        ticket: refs[0],
        sessionPid: during.driver!.sessionPid,
        logDir: during.driver!.logDir,
      });
    } finally {
      await mcp.close();
    }

    // A second driver on the same run is refused while this one is alive.
    const second = await cli(dir, ["run", "drive", "--run", runId, ...fake("review"), "--json"]);
    expect(second.status).toBe(4);
    expect(second.stderr).toContain("already has a driver");

    const stopped = await cli(dir, ["run", "stop", runId, "-m", "enough", "--json"], "vp");
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(await exited).toBe(0);

    const events = lines(out());
    expect(events.find((e) => e.event === "session_ended")).toMatchObject({ ended: "stopped", outcome: "failed" });
    // `run stop` itself failed and released the held ticket (every stop path does), so the
    // driver's own continue had nothing left to record.
    expect(events.at(-1)).toMatchObject({ event: "stop", reason: "stopped_by_human", recorded: null });
    expect(alive(pids.session)).toBe(false);
    expect(alive(pids.grandchild)).toBe(false);
    const issue = await showIssue(dir, refs[0]!);
    expect(issue.checkoutAgent).toBeNull();
    const after = await runOf(dir, runId);
    expect(after.run.tickets[0]).toMatchObject({ outcome: "failed", reason: "stopped_by_human: enough" });
    expect(after.driver).toBeNull();
  }, 60_000);

  it("an interrupted driver ends its session, leaves the ticket held and exits 130; the next driver resumes it", async () => {
    const { dir, refs } = await workspace(["resume me"]);
    const { out, exited } = startDriver(dir, ["--scope", "queue", ...fake("sleep"), "--poll", "0.2"]);
    const pidsFile = join(dir, `${refs[0]}.pids`);
    for (let i = 0; i < 150 && !existsSync(pidsFile); i++) await new Promise((r) => setTimeout(r, 100));
    const pids = JSON.parse(readFileSync(pidsFile, "utf8")) as { session: number; grandchild: number };
    const attached = lines(out())[0]!;
    process.kill(Number(attached.pid), "SIGINT");
    expect(await exited).toBe(130);
    expect(lines(out()).find((e) => e.event === "session_ended")).toMatchObject({ ended: "interrupted", outcome: null });
    expect(alive(pids.session)).toBe(false);
    expect(alive(pids.grandchild)).toBe(false);
    expect((await showIssue(dir, refs[0]!)).checkoutAgent).toBe(ACTOR);
    const runId = String(attached.runId);
    const held = await runOf(dir, runId);
    expect(held.run).toMatchObject({ state: "active", counts: { open: 1, failed: 0 } });
    expect(held.driver).toBeNull();

    const resumed = await cli(dir, ["run", "drive", "--run", runId, "--max-tickets", "1", ...fake("review"), "--poll", "0.2", "--json"]);
    expect(resumed.status).toBe(2); // budget options start a run; they need --scope
    const again = await cli(dir, ["run", "drive", "--run", runId, ...fake("done"), "--poll", "0.2", "--json"]);
    expect(again.status, again.stderr).toBe(0);
    const events = lines(again.stdout);
    expect(events.find((e) => e.event === "take")).toMatchObject({ ref: refs[0], resumed: true });
    expect(events.at(-1)).toMatchObject({ event: "stop", reason: "scope_empty" });
    // Two sessions of one ticket from two drivers: each keeps its own brief and logs, and
    // the second was told it is resuming.
    const logDir = String(attached.logDir);
    const briefs = readdirSync(logDir).filter((name) => name.startsWith(`001-${refs[0]}-`) && name.endsWith(".brief.md")).sort();
    expect(briefs).toHaveLength(2);
    expect(readFileSync(join(logDir, briefs[0]!), "utf8")).not.toContain("RESUMING");
    expect(readFileSync(join(logDir, briefs[1]!), "utf8")).toContain("RESUMING");
  }, 60_000);

  it("a wait sleeps and asks again; a stop during the wait ends the driver", async () => {
    const { dir, refs } = await workspace(["someone else's"]);
    expect((await cli(dir, ["checkout", refs[0]!, "--json"], "other-agent")).status).toBe(0);
    const { out, exited } = startDriver(dir, ["--scope", "queue", ...fake("review"), "--retry-after", "0.2", "--poll", "0.1"]);
    for (let i = 0; i < 150 && lines(out()).filter((e) => e.event === "wait").length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    const waits = lines(out()).filter((e) => e.event === "wait");
    expect(waits.length).toBeGreaterThanOrEqual(2); // asked again after the retry
    expect(waits[0]).toMatchObject({ reason: "waiting_on_others", retryAfterSeconds: 0.2 });
    const runId = String(lines(out())[0]!.runId);
    expect((await cli(dir, ["run", "stop", runId, "--json"], "vp")).status).toBe(0);
    expect(await exited).toBe(0);
    expect(lines(out()).at(-1)).toMatchObject({ event: "stop", reason: "stopped_by_human" });
    expect(lines(out()).some((e) => e.event === "session_started")).toBe(false);
  }, 60_000);
});


describe("nothing outlives its session", () => {
  it("a session that exits 0 takes the children it left running with it", async () => {
    const { dir, refs } = await workspace(["leaves a child"]);
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", "--max-tickets", "1", ...fake("background"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    expect(lines(drove.stdout).find((e) => e.event === "session_ended")).toMatchObject({ ended: "exited", exitCode: 0, outcome: null });
    const pids = readPids(dir, refs[0]!);
    await until(() => !alive(pids.grandchild), 3_000);
    expect(alive(pids.grandchild)).toBe(false);
  }, 60_000);

  it("a driver killed with -9 leaves its session; the next driver refuses to kill what it cannot prove is its own, naming the group, so the ticket never has two sessions", async () => {
    const { dir, refs } = await workspace(["orphaned"]);
    const first = startDriver(dir, ["--scope", "queue", ...fake("sleep"), "--poll", "0.2"]);
    await until(() => existsSync(join(dir, `${refs[0]}.pids`)));
    const pids = readPids(dir, refs[0]!);
    const attached = lines(first.out())[0]!;
    // The group the driver spawned. Its leader is not always the agent: a custom template
    // runs under /bin/sh, which forks the command on Linux (dash) and execs it on macOS.
    await until(() => lines(first.out()).some((e) => e.event === "session_started"));
    const group = Number(lines(first.out()).find((e) => e.event === "session_started")!.pid);
    expect(pgidOf(pids.session)).toBe(group);
    expect(pgidOf(pids.grandchild)).toBe(group);
    process.kill(Number(attached.pid), "SIGKILL");
    await first.exited;
    expect(alive(pids.session)).toBe(true); // nobody ended it
    const runId = String(attached.runId);
    expect((await runOf(dir, runId)).driver).toMatchObject({ alive: false, sessionPid: expect.any(Number) });

    // The pgid could by now lead a stranger: the driver refuses, names it, and kills nothing.
    const refused = await cli(dir, ["run", "drive", "--run", runId, ...fake("sleep"), "--poll", "0.2", "--json"]);
    expect(refused.status).toBe(4);
    const error = JSON.parse(refused.stderr.trim().split("\n").at(-1)!) as { code: string; message: string; detail: Record<string, unknown> };
    expect(error).toMatchObject({ code: "conflict", detail: { pgid: group, ticket: refs[0], driverPid: Number(attached.pid), sessionStartedAt: expect.any(String) } });
    expect(error.message).toContain(`kill -TERM -${group}`);
    expect(error.message).toContain("--forget-stale-session");
    expect(alive(pids.session)).toBe(true);

    // A person who checked it: --forget-stale-session goes on, still killing nothing.
    const second = startDriver(dir, ["--run", runId, ...fake("sleep"), "--poll", "0.2", "--forget-stale-session"]);
    await until(() => lines(second.out()).some((e) => e.event === "session_started"));
    const events = lines(second.out());
    expect(events.find((e) => e.event === "stale_session_forgotten")).toMatchObject({ pid: group, ticket: refs[0], driverPid: Number(attached.pid) });
    expect(events.find((e) => e.event === "take")).toMatchObject({ ref: refs[0], resumed: true });
    expect(alive(pids.session)).toBe(true);

    // The test started that orphan: end it, as the message says.
    process.kill(-group, "SIGKILL");
    await until(() => !alive(pids.session) && !alive(pids.grandchild), 3_000);
    expect((await cli(dir, ["run", "stop", runId, "--json"], "vp")).status).toBe(0);
    expect(await second.exited).toBe(0);
  }, 60_000);

  it("a second Ctrl-C KILLs a session that ignores TERM at once, and the driver still cleans up", async () => {
    const { dir, refs } = await workspace(["stubborn"]);
    const driver = startDriver(dir, ["--scope", "queue", ...fake("stubborn"), "--poll", "0.2"]);
    await until(() => existsSync(join(dir, `${refs[0]}.pids`)));
    const pids = readPids(dir, refs[0]!);
    const attached = lines(driver.out())[0]!;
    const began = Date.now();
    process.kill(Number(attached.pid), "SIGINT");
    await new Promise((r) => setTimeout(r, 400));
    expect(alive(pids.session)).toBe(true); // TERM ignored; inside the five-second grace
    process.kill(Number(attached.pid), "SIGINT");
    expect(await driver.exited).toBe(130);
    expect(Date.now() - began).toBeLessThan(4_000); // did not wait out the grace
    expect(alive(pids.session)).toBe(false);
    expect(alive(pids.grandchild)).toBe(false);
    expect((await runOf(dir, String(attached.runId))).driver).toBeNull();
  }, 60_000);

  it("a run stop gives a session that ignores TERM its grace, then KILLs it, and the driver still cleans up", async () => {
    const { dir, refs } = await workspace(["stubborn to a stop"]);
    const driver = startDriver(dir, ["--scope", "queue", ...fake("stubborn"), "--poll", "0.2"]);
    await until(() => existsSync(join(dir, `${refs[0]}.pids`)));
    const pids = readPids(dir, refs[0]!);
    const runId = String(lines(driver.out())[0]!.runId);
    expect((await cli(dir, ["run", "stop", runId, "-m", "enough", "--json"], "vp")).status).toBe(0);
    await until(() => lines(driver.out()).some((e) => e.event === "session_ended"), 1_000);
    expect(lines(driver.out()).some((e) => e.event === "session_ended")).toBe(false); // still in the grace
    expect(alive(pids.session)).toBe(true); // TERM ignored; not KILLed with its shell
    expect(await driver.exited).toBe(0);
    expect(lines(driver.out()).find((e) => e.event === "session_ended")).toMatchObject({ ended: "stopped", outcome: "failed" });
    expect(alive(pids.session)).toBe(false);
    expect(alive(pids.grandchild)).toBe(false);
    expect((await runOf(dir, runId)).driver).toBeNull();
  }, 60_000);

  it("a driver that fails mid-session ends the session before it forgets driver.json, so nothing is orphaned", async () => {
    const { dir, refs } = await workspace(["driver fails"]);
    const driver = startDriver(dir, ["--scope", "queue", ...fake("sleep"), "--poll", "0.2"]);
    await until(() => existsSync(join(dir, `${refs[0]}.pids`)));
    const pids = readPids(dir, refs[0]!);
    const attached = lines(driver.out())[0]!;
    // The next heartbeat writes driver.json through this temp name: a directory there makes
    // it throw inside the poll loop.
    mkdirSync(join(dir, ".staple", "runs", String(attached.runId), `driver.json.${Number(attached.pid)}.tmp`));
    // Without the group ended, the live session also keeps the failed driver from exiting.
    const code = await Promise.race([driver.exited, new Promise<"still running">((r) => setTimeout(() => r("still running"), 15_000))]);
    expect(alive(pids.session)).toBe(false);
    expect(code).not.toBe("still running");
    expect(code).not.toBe(0);
    expect(driver.err()).toContain("EISDIR");
    expect(alive(pids.grandchild)).toBe(false);
    expect(existsSync(join(dir, ".staple", "runs", String(attached.runId), "driver.json"))).toBe(false);
  }, 60_000);

  it("two drivers started on one run at the same instant: one attaches, the other is refused", async () => {
    const { dir } = await workspace(["contended"]);
    const started = await cli(dir, ["run", "start", "--scope", "queue", "--json"]);
    const runId = String((JSON.parse(started.stdout) as { id: string }).id);
    const a = startDriver(dir, ["--run", runId, ...fake("sleep"), "--poll", "0.2"]);
    const b = startDriver(dir, ["--run", runId, ...fake("sleep"), "--poll", "0.2"]);
    const loser = await Promise.race([a.exited.then(() => a), b.exited.then(() => b)]);
    const winner = loser === a ? b : a;
    expect(await loser.exited, loser.err()).toBe(4);
    expect(loser.err()).toContain("already has a driver");
    await until(() => lines(winner.out()).some((e) => e.event === "session_started"));
    expect(lines(winner.out()).filter((e) => e.event === "session_started")).toHaveLength(1);
    expect((await cli(dir, ["run", "stop", runId, "--json"], "vp")).status).toBe(0);
    expect(await winner.exited).toBe(0);
  }, 60_000);
});

describe("the driver lock", () => {
  it("a run whose lock a live process holds is refused, even with no driver.json yet; a dead owner's lock is taken over", async () => {
    const { dir } = await workspace(["locked"]);
    const started = await cli(dir, ["run", "start", "--scope", "queue", "--json"]);
    const runId = String((JSON.parse(started.stdout) as { id: string }).id);
    const runDir = join(dir, ".staple", "runs", runId);
    mkdirSync(runDir, { recursive: true });
    // This test's own process: alive on this host, and no driver.json has been written.
    writeFileSync(join(runDir, "driver.lock"), JSON.stringify({ pid: process.pid, host: hostname() }));
    const refused = await cli(dir, ["run", "drive", "--run", runId, ...fake("done"), "--poll", "0.2", "--json"]);
    expect(refused.status).toBe(4);
    expect(refused.stderr).toContain(`pid ${process.pid}`);

    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
    writeFileSync(join(runDir, "driver.lock"), JSON.stringify({ pid: Number(dead.stdout), host: hostname() }));
    const drove = await cli(dir, ["run", "drive", "--run", runId, ...fake("done"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    expect(lines(drove.stdout).at(-1)).toMatchObject({ event: "stop", reason: "scope_empty" });
    expect(existsSync(join(runDir, "driver.lock"))).toBe(false); // released on exit
  }, 60_000);
});

describe("the main-line guard", () => {
  it("a session that moves master is failed touched_main_line and the run is stopped", async () => {
    const { dir, refs } = await workspace(["lands on master", "never reached"]);
    mkdirSync(join(dir, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/master\n");
    writeFileSync(join(dir, ".git", "refs", "heads", "master"), "1111111111111111111111111111111111111111\n");
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("mainline"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    expect(events.find((e) => e.event === "main_line_moved")).toMatchObject({ ref: refs[0], moves: ["master 111111111111 -> 222222222222"] });
    expect(events.find((e) => e.event === "session_ended")).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/^touched_main_line: /) });
    expect(events.at(-1)).toMatchObject({ event: "stop", reason: "touched_main_line", recorded: { ref: refs[0], outcome: "failed" } });
    expect(events.filter((e) => e.event === "take")).toHaveLength(1); // nothing more ran
    const { run } = await runOf(dir, String(events[0]!.runId));
    expect(run.stop).toMatchObject({ reason: "touched_main_line", by: "staple run drive", note: expect.stringContaining("touched_main_line"), detail: { ticket: refs[0] } });
  }, 60_000);

  it("a driver interrupted after its session moved master still leaves the ticket failed and released", async () => {
    const { dir, refs } = await workspace(["lands and lingers"]);
    mkdirSync(join(dir, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/master\n");
    writeFileSync(join(dir, ".git", "refs", "heads", "master"), "1111111111111111111111111111111111111111\n");
    const driver = startDriver(dir, ["--scope", "queue", ...fake("mainline-sleep"), "--poll", "0.2"]);
    await until(() => existsSync(join(dir, `${refs[0]}.pids`)));
    const pids = readPids(dir, refs[0]!);
    process.kill(Number(lines(driver.out())[0]!.pid), "SIGINT");
    expect(await driver.exited).toBe(130);
    expect(alive(pids.session)).toBe(false);
    expect((await showIssue(dir, refs[0]!)).checkoutAgent).toBeNull();
    const { run } = await runOf(dir, String(lines(driver.out())[0]!.runId));
    expect(run).toMatchObject({ state: "stopped", stop: { reason: "touched_main_line" } });
    expect(run.tickets[0]).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/^touched_main_line: /) });
  }, 60_000);

  it("a driver interrupted after a session moved master and handed its ticket on still records it failed", async () => {
    const { dir, refs } = await workspace(["lands and hands on"]);
    mkdirSync(join(dir, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/master\n");
    writeFileSync(join(dir, ".git", "refs", "heads", "master"), "1111111111111111111111111111111111111111\n");
    const driver = startDriver(dir, ["--scope", "queue", ...fake("mainline-handed-on"), "--poll", "0.2"]);
    await until(() => existsSync(join(dir, `${refs[0]}.pids`)));
    // Not held any more, so run stop has nothing to release: only the driver knows it failed.
    for (let i = 0; i < 150 && (await showIssue(dir, refs[0]!)).status !== "in_review"; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await showIssue(dir, refs[0]!)).status).toBe("in_review");
    process.kill(Number(lines(driver.out())[0]!.pid), "SIGINT");
    expect(await driver.exited).toBe(130);
    const { run } = await runOf(dir, String(lines(driver.out())[0]!.runId));
    expect(run).toMatchObject({ state: "stopped", stop: { reason: "touched_main_line" } });
    expect(run.tickets[0]).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/^touched_main_line: /) });
  }, 60_000);

  it("says once, at attach, that a reftable repository's main line cannot be guarded", async () => {
    const { dir } = await workspace(["unguarded"]);
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/master\n");
    writeFileSync(join(dir, ".git", "config"), "[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = reftable\n");
    const drove = await cli(dir, ["run", "drive", "--scope", "queue", "--max-tickets", "1", ...fake("review"), "--poll", "0.2", "--json"]);
    expect(drove.status, drove.stderr).toBe(0);
    const events = lines(drove.stdout);
    expect(events.filter((e) => e.event === "main_line_unguarded")).toEqual([{ event: "main_line_unguarded", reason: expect.stringContaining("reftable") }]);
    expect(mainLineSnapshot(dir)).toBeNull();
  }, 60_000);

  it("knows a reftable repository by a quoted, commented setting and by its reftable directory", () => {
    const quoted = tempDir("run-drive-guard");
    cleanup.push(quoted);
    mkdirSync(join(quoted, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(join(quoted, ".git", "config"), '[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = "reftable" ; set by init\n');
    expect(mainLineGuardGap(quoted)).toContain("reftable");
    expect(mainLineSnapshot(quoted)).toBeNull();
    const byDirectory = tempDir("run-drive-guard");
    cleanup.push(byDirectory);
    mkdirSync(join(byDirectory, ".git", "reftable"), { recursive: true });
    writeFileSync(join(byDirectory, ".git", "config"), "[core]\n\trepositoryformatversion = 1\n");
    expect(mainLineGuardGap(byDirectory)).toContain("reftable");
    const files = tempDir("run-drive-guard");
    cleanup.push(files);
    mkdirSync(join(files, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(join(files, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    expect(mainLineGuardGap(files)).toBeNull();
  });

  it("reads a linked worktree's shared refs and packed-refs, with no git process", () => {
    const root = tempDir("run-drive-guard");
    cleanup.push(root);
    const common = join(root, "main-checkout", ".git");
    const worktreeGitDir = join(common, "worktrees", "wt");
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(join(common, "refs", "heads"), { recursive: true });
    writeFileSync(join(worktreeGitDir, "commondir"), "../..\n");
    writeFileSync(join(common, "packed-refs"), "# pack-refs with: peeled\naaaa refs/heads/main\nbbbb refs/heads/feature\n");
    const wt = join(root, "wt");
    mkdirSync(join(wt, "sub"), { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${worktreeGitDir}\n`);
    expect(mainLineSnapshot(join(wt, "sub"))).toEqual({ master: null, main: "aaaa" });
    writeFileSync(join(common, "refs", "heads", "master"), "cccc\n");
    const after = mainLineSnapshot(wt);
    expect(after).toEqual({ master: "cccc", main: "aaaa" });
    expect(mainLineMoves({ master: null, main: "aaaa" }, after)).toEqual(["master (none) -> cccc"]);
    expect(mainLineSnapshot(root)).toBeNull();
  });
});

describe("a driven session keeps its claim live", () => {
  /**
   * In process, so the heartbeat's interval can be short: `drive()` itself over a scratch
   * workspace, the fake agent's `sleep` session (alive, writing nothing) as the session. The
   * steal threshold is a few seconds and the wait is real, so the claim's silence is too.
   */
  async function driveSleeper(heartbeatMs: number, tweak: (store: DriveOptions["store"]) => DriveOptions["store"] = (store) => store) {
    const { dir, refs } = await workspace(["thinks for a long time"]);
    const dbFile = join(dir, ".staple", "staple.db");
    const opened = openWorkspace(dbFile);
    const runs = opened.store.runs();
    const run = runs.start({ actor: ACTOR, scope: "queue" });
    const events: DriveEvent[] = [];
    const controller = new AbortController();
    const driving = drive({
      store: tweak(opened.store),
      runs,
      dbFile,
      runId: run.id,
      agent: "custom",
      command: fake("sleep")[3]!,
      model: null,
      fullAccess: false,
      finish: "in_review",
      cwd: dir,
      instructions: null,
      ticketTimeoutMs: null,
      retryAfterSeconds: null,
      pollMs: 100,
      attemptHeartbeatMs: heartbeatMs,
      killGraceMs: 2000,
      env: bareEnv(env()),
      signal: controller.signal,
      report: (event) => events.push(event),
    });
    const pidsFile = join(dir, `${refs[0]}.pids`);
    for (let i = 0; i < 150 && !existsSync(pidsFile); i++) await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(pidsFile), JSON.stringify(events)).toBe(true);
    return { dir, ref: refs[0]!, store: opened.store, events, controller, driving };
  }

  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("a live session that writes nothing is never stale; once it exits, the claim goes quiet and steal-if-stale takes it", async () => {
    const { dir, ref, store, events, controller, driving } = await driveSleeper(200);
    try {
      // Alive and silent past the threshold: the driver's heartbeats keep the claim live.
      await pause(3000);
      expect(store.claimActivity(ref)!.idleSeconds).toBeLessThan(2);
      const refused = await cli(dir, ["checkout", ref, "--steal-if-stale", "2s", "--json"], "thief");
      expect(refused.status, refused.stdout).not.toBe(0);
      expect((await showIssue(dir, ref)).checkoutAgent).toBe(ACTOR);

      // The session ends (the driver is interrupted: the ticket stays held) and nothing beats.
      controller.abort();
      expect((await driving).interrupted).toBe(true);
      expect(events.find((e) => e.event === "session_ended")).toMatchObject({ ended: "interrupted" });
      expect((await showIssue(dir, ref)).checkoutAgent).toBe(ACTOR);
      await pause(3000);
      expect(store.claimActivity(ref)!.idleSeconds).toBeGreaterThanOrEqual(2);
      const stolen = await cli(dir, ["checkout", ref, "--steal-if-stale", "2s", "--json"], "thief");
      expect(stolen.status, stolen.stderr).toBe(0);
      expect((await showIssue(dir, ref)).checkoutAgent).toBe("thief");
      expect(events.some((e) => e.event === "attempt_heartbeat_failed")).toBe(false);
    } finally {
      controller.abort();
      await driving.catch(() => undefined);
      store.db.close();
    }
  }, 60_000);

  it("a heartbeat the store refuses is reported once and never fails the driver or the session", async () => {
    let calls = 0;
    const { store, events, controller, driving } = await driveSleeper(100, (store) =>
      Object.assign(Object.create(store) as typeof store, {
        recordAttemptEvent: () => {
          calls += 1;
          throw new Error("database is locked");
        },
      }),
    );
    try {
      await pause(1000);
      expect(calls).toBeGreaterThan(2);
      expect(events.filter((e) => e.event === "attempt_heartbeat_failed")).toEqual([
        { event: "attempt_heartbeat_failed", ref: expect.any(String), message: "database is locked" },
      ]);
      expect(events.some((e) => e.event === "session_ended")).toBe(false);
      controller.abort();
      expect((await driving).interrupted).toBe(true);
    } finally {
      controller.abort();
      await driving.catch(() => undefined);
      store.db.close();
    }
  }, 60_000);

  it("reports an overlap and a release request from the heartbeat once each, and never ends the session", async () => {
    let calls = 0;
    const other = { repositoryId: "r", workspace: "web", issueId: "o", identifier: "WEB-7", title: "Other", checkoutAgent: "ada" };
    const { store, events, controller, driving } = await driveSleeper(100, (store) =>
      Object.assign(Object.create(store) as typeof store, {
        recordAttemptEvent: (...args: Parameters<typeof store.recordAttemptEvent>) => {
          calls += 1;
          const beat = store.recordAttemptEvent(...args);
          return {
            ...beat,
            overlapWarnings: [{ pairKey: "pair-1", issue: { ...other, identifier: args[0] }, other, files: ["src/a.ts"], matches: [] }],
            releaseRequested: { otherIdentifier: "WEB-7", otherWorkspace: "web", files: ["src/a.ts"], by: "vp", at: "2026-12-20T00:00:00.000Z",
              message: "Overlap with WEB-7 in web. vp asks you to release this ticket at the next handoff." },
          };
        },
      }),
    );
    try {
      await pause(1000);
      expect(calls).toBeGreaterThan(2);
      expect(events.filter((e) => e.event === "overlap_warning")).toEqual([
        { event: "overlap_warning", ref: expect.any(String), overlaps: [{ pairKey: "pair-1", otherRef: "WEB-7", otherWorkspace: "web", otherAgent: "ada", files: ["src/a.ts"] }] },
      ]);
      expect(events.filter((e) => e.event === "release_requested")).toEqual([
        { event: "release_requested", ref: expect.any(String), otherIdentifier: "WEB-7", by: "vp", message: expect.stringContaining("release this ticket") },
      ]);
      expect(events.some((e) => e.event === "session_ended")).toBe(false);
      controller.abort();
      expect((await driving).interrupted).toBe(true);
    } finally {
      controller.abort();
      await driving.catch(() => undefined);
      store.db.close();
    }
  }, 60_000);
});

describe("run drive options", () => {
  it("--dry-run prints the exact command and the brief, and starts and claims nothing", async () => {
    const { dir, refs } = await workspace(["first"]);
    const dry = await cli(dir, ["run", "drive", "--scope", "queue", "--agent", "codex", "--model", "gpt-5-mini", "--dry-run", "--json"]);
    expect(dry.status, dry.stderr).toBe(0);
    const shown = JSON.parse(dry.stdout) as Record<string, any>;
    expect(shown).toMatchObject({ dryRun: true, next: { ref: refs[0] }, file: "codex", cwd: dir });
    expect(shown.args.slice(0, 5)).toEqual(["exec", "--color", "never", "-C", dir]);
    expect(shown.args.slice(-2)).toEqual(["-m", "gpt-5-mini"]);
    expect(shown.args[5]).toBe(shown.brief);
    expect(shown.command).toContain(`"$(cat `);
    const runs = await cli(dir, ["run", "status", "--all", "--json"]);
    expect(JSON.parse(runs.stdout)).toEqual({ runs: [] });
    expect((await showIssue(dir, refs[0]!)).checkoutAgent).toBeNull();
  }, 60_000);

  it("--dry-run --scope <milestone> shows the goal section the goal run's brief would carry, and opens no gate", async () => {
    const { dir, refs } = await workspace(["member"]);
    const made = await cli(dir, ["milestone", "new", "Goal", "--criteria", "Docs written;Tests pass", "--json"], "vp");
    expect(made.status, made.stderr).toBe(0);
    const milestone = String((JSON.parse(made.stdout) as { milestone: { identifier: string } }).milestone.identifier);
    expect((await cli(dir, ["milestone", "add", milestone, refs[0]!, "--json"], "vp")).status).toBe(0);
    const dry = await cli(dir, ["run", "drive", "--scope", milestone, "--agent", "codex", "--goal-cap", "2", "--dry-run", "--json"]);
    expect(dry.status, dry.stderr).toBe(0);
    const shown = JSON.parse(dry.stdout) as Record<string, any>;
    expect(shown).toMatchObject({ dryRun: true, next: { ref: refs[0] } });
    expect(shown.brief).toContain(`## The goal: milestone ${milestone} "Goal"`);
    expect(shown.brief).toContain("1. [unknown] Docs written");
    expect(shown.brief).toContain(`staple milestone criterion ${milestone} <n> --met`);
    // A preview: no run, no gate, nothing claimed.
    expect(JSON.parse((await cli(dir, ["run", "status", "--all", "--json"])).stdout)).toEqual({ runs: [] });
    expect((JSON.parse((await cli(dir, ["show", milestone, "--json"])).stdout) as { gate: unknown }).gate).toBeNull();
    expect((await showIssue(dir, refs[0]!)).checkoutAgent).toBeNull();
    // Goal options are read as run start reads them: refused on a scope that is not a milestone.
    const epicless = await cli(dir, ["run", "drive", "--scope", "queue", "--agent", "codex", "--gate-owner", "alice", "--dry-run", "--json"]);
    expect(epicless.status).toBe(2);
  }, 90_000);

  it("the help and design/runs.md name every option run drive parses", () => {
    const source = readFileSync(join(REPO_ROOT, "src/commands/run-drive.ts"), "utf8");
    const block = source.slice(source.indexOf("options: {"), source.indexOf("},\n  });"));
    const flags = [...block.matchAll(/^\s+"?([a-z-]+)"?: \{ type:/gm)].map((match) => match[1]!).filter((flag) => !["db", "ws", "help", "actor"].includes(flag));
    expect(flags.length).toBeGreaterThan(15);
    const help = spawnSync(process.execPath, cliNodeArgs(["run", "drive", "--help"]), { cwd: REPO_ROOT, encoding: "utf8", env: bareEnv(env()) }).stdout;
    const docs = readFileSync(join(REPO_ROOT, "design/runs.md"), "utf8");
    const synopsis = docs.slice(docs.indexOf("staple run drive [--run <id>"), docs.indexOf("```", docs.indexOf("staple run drive [--run <id>")));
    expect(flags.filter((flag) => !help.includes(`--${flag}`))).toEqual([]);
    expect(flags.filter((flag) => !synopsis.includes(`--${flag}`))).toEqual([]);
  });

  it("--dry-run --scope refuses what run start refuses: a bad budget, and a live run over the scope", async () => {
    const { dir } = await workspace(["x"]);
    for (const [flags, message] of [
      [["--max-tickets", "0"], "--max-tickets is a whole number of at least 1"],
      [["--until", "garbage"], "--until takes an ISO-8601 instant"],
      [["--ceiling", "500"], "--ceiling is a used percentage"],
    ] as const) {
      const dry = await cli(dir, ["run", "drive", "--scope", "queue", "--agent", "codex", ...flags, "--dry-run", "--json"]);
      expect(dry.status, `${flags.join(" ")}: ${dry.stdout}`).toBe(2);
      expect(dry.stderr).toContain(message);
    }
    expect(JSON.parse((await cli(dir, ["run", "status", "--all", "--json"])).stdout)).toEqual({ runs: [] });
    const started = await cli(dir, ["run", "start", "--scope", "queue", "--json"]);
    expect(started.status, started.stderr).toBe(0);
    const live = await cli(dir, ["run", "drive", "--scope", "queue", "--agent", "codex", "--dry-run", "--json"]);
    expect(live.status).toBe(4);
    expect(live.stderr).toContain("already has a live run");
  }, 90_000);

  it("refuses an unknown agent, a custom agent without a template, --run with --scope, a zero poll and a zero retry, before starting a run", async () => {
    const { dir } = await workspace(["x"]);
    const unknown = await cli(dir, ["run", "drive", "--scope", "queue", "--agent", "nope", "--json"]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("Unknown --agent");
    const bare = await cli(dir, ["run", "drive", "--scope", "queue", "--agent", "custom", "--json"]);
    expect(bare.status).toBe(2);
    const both = await cli(dir, ["run", "drive", "--scope", "queue", "--run", "abcdefgh", "--agent", "claude", "--json"]);
    expect(both.status).toBe(2);
    const busy = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("review"), "--poll", "0", "--json"]);
    expect(busy.status).toBe(2);
    const spin = await cli(dir, ["run", "drive", "--scope", "queue", ...fake("review"), "--retry-after", "0", "--json"]);
    expect(spin.status).toBe(2);
    const runs = await cli(dir, ["run", "status", "--all", "--json"]);
    expect(JSON.parse(runs.stdout)).toEqual({ runs: [] });
  }, 60_000);
});

describe("provider rows", () => {
  const values: PlaceholderValues = {
    ref: "ABC-1",
    title: "t",
    brief: "the brief's text",
    brief_file: "/w/.staple/runs/r/001-ABC-1.brief.md",
    workspace: "/w",
    db: "/w/.staple/staple.db",
    run: "r",
    actor: "bot",
    model: "haiku",
    log_dir: "/w/.staple/runs/r",
  };

  it("claude runs headless with the brief, JSON output and the model", () => {
    const command = sessionCommand("claude", null, values);
    expect(command.file).toBe("claude");
    expect(command.args).toEqual(["-p", "the brief's text", "--output-format", "json", "--no-session-persistence", "--model", "haiku"]);
    expect(command.unsetEnv).toContain("CLAUDECODE");
  });

  it("adds no permission flag unless --full-access asks for one", () => {
    expect(sessionCommand("claude", null, values).args).not.toContain("--permission-mode");
    expect(sessionCommand("codex", null, values).args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(sessionCommand("claude", null, values, { fullAccess: true }).args).toContain("bypassPermissions");
    expect(sessionCommand("codex", null, values, { fullAccess: true }).args).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(() => sessionCommand("custom", "run {ref}", values, { fullAccess: true })).toThrow(/--full-access applies to the built-in providers/);
  });

  it("a model flag is left out when no model is given", () => {
    expect(sessionCommand("claude", null, { ...values, model: "" }).args).not.toContain("--model");
  });

  it("a custom template substitutes every placeholder shell-quoted", () => {
    const template = PLACEHOLDERS.map((name) => `{${name}}`).join(" ");
    const command = sessionCommand("custom", template, values);
    expect(command.file).toBe("/bin/sh");
    expect(command.args[1]).toBe(`ABC-1 t 'the brief'\\''s text' /w/.staple/runs/r/001-ABC-1.brief.md /w /w/.staple/staple.db r bot haiku /w/.staple/runs/r`);
  });

  it("every row names only placeholders the driver fills", () => {
    for (const row of Object.values(DRIVE_PROVIDERS)) {
      for (const arg of [...row.args, ...row.modelArgs]) {
        for (const [, name] of arg.matchAll(/\{([a-z_]+)\}/g)) expect(PLACEHOLDERS).toContain(name);
      }
    }
  });
});

describe("no merge path", () => {
  const DRIVER_SOURCES = ["src/core/run-driver.ts", "src/commands/run-drive.ts", "src/core/run-attachment.ts", "src/core/main-line-guard.ts"];

  /**
   * A lint, and knowingly only that: the guard test above is what catches a session that
   * lands work on the main line. This keeps the driver's own code from growing a second
   * way to start a process: one import of child_process, in one file, of `spawn` alone,
   * called once, with the provider's command; no dynamic import or require anywhere.
   */
  it("the driver's code starts one kind of process, the provider's session, and names no merge", () => {
    for (const file of [...DRIVER_SOURCES, "src/core/run-brief.ts"]) {
      const text = readFileSync(join(REPO_ROOT, file), "utf8");
      if (file !== "src/core/run-brief.ts") expect(text, file).not.toMatch(/merge/i);
      expect(text, file).not.toMatch(/["'`](git|gh)["'`]/);
      expect(text, file).not.toMatch(/\b(require|import)\s*\(/);
      expect(text, file).not.toMatch(/process\.binding|process\.dlopen|worker_threads|node:cluster/);
      const imports = [...text.matchAll(/import\s+([^;]*?)\s+from\s+["'](node:)?child_process["']/g)].map((m) => m[1]);
      expect(imports, file).toEqual(file === "src/core/run-driver.ts" ? ["{ spawn }"] : []);
    }
    const driver = readFileSync(join(REPO_ROOT, "src/core/run-driver.ts"), "utf8");
    // `spawn` used once, as a call, on the provider's command: never passed around or indexed.
    // (The child's "spawn" event name, quoted, is not the function.)
    expect([...driver.matchAll(/(?<!")\bspawn\b(?!")/g)].map((m) => driver.slice(m.index, m.index + 20))).toEqual([
      'spawn } from "node:c',
      "spawn(command.file, ",
    ]);
  });

  it("the brief forbids merging and puts the adversarial review before the finish", () => {
    const brief = buildBrief({ ref: "ABC-1", title: "t", workspace: "/w", db: "/w/.staple/staple.db", runId: "r", actor: "bot", finish: "in_review", instructions: null });
    expect(brief).toContain("NEVER merge anything into master or main");
    expect(brief).toContain("gh pr merge");
    const review = brief.indexOf("Adversarial review, before you finish");
    const finish = brief.indexOf("staple status ABC-1 in_review");
    expect(review).toBeGreaterThan(-1);
    expect(finish).toBeGreaterThan(review);
    expect(brief).toContain("Reproduce, do not read");
    expect(brief).toContain("ALREADY CHECKED OUT");
    expect(brief).toContain("STAPLE_AGENT=bot");
    expect(buildBrief({ ref: "ABC-1", title: "t", workspace: "/w", db: "/d", runId: "r", actor: "bot", finish: "done", instructions: "run make check" })).toMatch(
      /staple done ABC-1[\s\S]*run make check/,
    );
  });
});

describe("elastic initiative capacity", () => {
  async function team() {
    const { dir } = await workspace([]);
    const second = tempDir("drive-peer");
    cleanup.push(second);
    // Two linked worktrees share refs but have their own indexes and HEADs.
    const linked = join(dir, ".git", "worktrees", "peer");
    mkdirSync(linked, { recursive: true });
    writeFileSync(join(second, ".git"), `gitdir: ${linked}\n`);
    writeFileSync(join(linked, "commondir"), "../..");
    const ws = openWorkspace(join(dir, ".staple", "staple.db"));
    const scope = ws.store.createIssue({ title: "Team scope", kind: "epic" }).identifier;
    const first = ws.store.createIssue({ title: "First", parent: scope }).identifier;
    ws.store.createIssue({ title: "Next", parent: scope, blockedBy: [first] });
    ws.store.createIssue({ title: "Also next", parent: scope, blockedBy: [first] });
    ws.store.db.close();
    return { dir, second, scope, first };
  }

  it("adds sessions only as the dependency graph widens, in separate directories", async () => {
    const { dir, second, scope, first } = await team();
    const args = ["run", "drive", "--scope", scope, "--worker-cwd", second, "--retry-after", "0.1", "--poll", "0.1", "--json", ...fake("done")];
    const preview = await cli(dir, [...args, "--dry-run"]);
    expect(preview.status, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout).workers).toHaveLength(2);
    expect(JSON.parse(preview.stdout).brief).toContain("prerequisite commits");
    const result = await cli(dir, args);
    expect(result.status, result.stderr).toBe(0);
    const events = lines(result.stdout);
    const takes = events.filter((e) => e.event === "take");
    expect(takes).toHaveLength(3);
    expect(takes[0]?.ref).toBe(first);
    // Closing the prerequisite releases its dependants before the provider process exits.
    expect(events.slice(0, events.indexOf(takes[1]!)).some((event) => event.event === "wait")).toBe(true);
    for (const session of events.filter((e) => e.event === "session_started")) {
      expect(readFileSync(String(session.brief), "utf8")).toContain("prerequisite commits");
    }
    const firstSuccessorExit = events.findIndex((event) => event.event === "session_ended" && event.ref !== first);
    expect(events.indexOf(takes[2]!)).toBeLessThan(firstSuccessorExit);
    const ws = openWorkspace(join(dir, ".staple", "staple.db"));
    try {
      for (const take of takes) expect(ws.store.getIssue(String(take.ref)).status).toBe("done");
    } finally {
      ws.store.db.close();
    }
    expect(new Set(takes.map((e) => e.worker))).toHaveLength(2);
    expect(new Set(takes.map((e) => e.ref))).toHaveLength(3);
    expect(readdirSync(second).filter((file) => file.endsWith(".txt"))).toHaveLength(1);
    expect(events.filter((e) => e.event === "stop")).toHaveLength(2);
  }, 60_000);

  it("stops waiting peers after a failure streak without touching other runs", async () => {
    const { dir, second, scope } = await team();
    const ws = openWorkspace(join(dir, ".staple", "staple.db"));
    try {
      const tracker = ws.store.runs();
      const outside = tracker.start({ actor: "outside", scope: "queue" });
      const result = await cli(dir, ["run", "drive", "--scope", scope, "--worker-cwd", second, "--poll", "0.1", "--json", ...fake("fail")]);
      expect(result.status, result.stderr).toBe(0);
      const stops = lines(result.stdout).filter((e) => e.event === "stop");
      expect(stops.map((e) => e.reason).sort()).toEqual(["failure_streak", "stopped_by_human"]);
      expect(tracker.get(outside.id).state).toBe("active");
      for (const stop of stops) expect(tracker.get(String(stop.runId)).counts.open).toBe(0);
    } finally {
      ws.store.db.close();
    }
  }, 30_000);

  it("refuses a conflicting worker before starting any new run and never multiplies a ticket budget", async () => {
    const { dir, second, scope } = await team();
    const ws = openWorkspace(join(dir, ".staple", "staple.db"));
    try {
      const tracker = ws.store.runs();
      const args = ["run", "drive", "--scope", scope, "--worker-cwd", second, "--json", ...fake("idle")];
      expect((await cli(dir, [...args, "--max-tickets", "1"])).status).toBe(2);
      expect(tracker.statuses({ all: true })).toHaveLength(0);
      const existing = tracker.start({ actor: ACTOR + "-2", scope });
      const refused = await cli(dir, args);
      expect(refused.status).not.toBe(0);
      expect(tracker.statuses({ all: true }).map(({ run }) => run.id)).toEqual([existing.id]);
    } finally {
      ws.store.db.close();
    }
  });

  it("refuses sibling directories from one checkout, even when named via a gitdir pointer", async () => {
    const { dir, second, scope } = await team();
    const one = join(dir, "one");
    const two = join(dir, "two");
    mkdirSync(one);
    mkdirSync(two);
    writeFileSync(join(second, ".git"), `gitdir: ${join(dir, ".git")}\n`);
    for (const peer of [two, second]) {
      const result = await cli(dir, ["run", "drive", "--scope", scope, "--cwd", one, "--worker-cwd", peer, "--dry-run", "--json", ...fake("idle")]);
      expect(result.status).toBe(2);
    }
  });

  it("does not adopt a manual claim under an automatically assigned worker name", async () => {
    const { dir, second, scope, first } = await team();
    const ws = openWorkspace(join(dir, ".staple", "staple.db"));
    try {
      ws.store.checkoutIssue(first, ACTOR + "-2");
      const result = await cli(dir, ["run", "drive", "--scope", scope, "--worker-cwd", second, "--json", ...fake("idle")]);
      expect(result.status).not.toBe(0);
      expect(ws.store.getIssue(first).checkoutAgent).toBe(ACTOR + "-2");
      expect(ws.store.runs().statuses({ all: true })).toHaveLength(0);
    } finally {
      ws.store.db.close();
    }
  });

  it("rejects overlapping directories and a queue before starting or claiming work", async () => {
    const { dir, second, scope } = await team();
    for (const [target, folder] of [[scope, dir], [scope, join(dir, ".staple")], ["queue", second], [" QUEUE ", second], [scope, join(second, "missing")]] as const) {
      const result = await cli(dir, ["run", "drive", "--scope", target, "--worker-cwd", folder, "--json", ...fake("idle")]);
      expect(result.status).toBe(2);
    }
    expect(JSON.parse((await cli(dir, ["run", "status", "--all", "--json"])).stdout).runs).toHaveLength(0);
  });
});

it("previews a drain while primary work is held without taking it", async () => {
  const { dir } = await workspace([]);
  const create = async (...args: string[]) => JSON.parse((await cli(dir, ["new", ...args, "--json"])).stdout).identifier;
  const epic = await create("Drain preview", "--kind", "epic");
  const child = await create("Held", "--parent", epic);
  const finding = await create("Optional", "--found-in", child);
  expect((await cli(dir, ["checkout", child, "--json"], "somebody")).status).toBe(0);
  const args = ["run", "drive", "--scope", epic, "--followups", "drain_all", "--agent", "codex", "--dry-run", "--json"];
  const dry = await cli(dir, args);
  expect(dry.status, dry.stderr).toBe(0);
  expect(JSON.parse(dry.stdout)).toMatchObject({ next: { ref: finding }, brief: expect.stringContaining(`Follow-up from ${child}`) });
  expect(JSON.parse((await cli(dir, [...args, "--followup-cap", "0"])).stdout).next).toBeNull();
  expect((await showIssue(dir, finding)).checkoutAgent).toBeNull();
});
