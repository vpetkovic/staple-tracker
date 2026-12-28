/**
 * From a checkout to the Usage page, with nothing between them replaced: the real CLI in a
 * child process, the stop hook exactly as `run hook install` wrote it into the client's
 * settings, the detached scan that hook starts, and `GET /api/issue` and `GET /api/usage`
 * from the real server. The files an agent CLI keeps (transcripts, rollouts) are written
 * here in that CLI's shape. Each test has its own home, repository and workspace.
 */
import { once } from "node:events";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shellQuote } from "../src/core/run-driver.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

type Json = Record<string, any>;
type Client = "claude" | "codex" | "antigravity";

let root: string;
let home: string;
let repo: string;
let launcher: string;
let ui: UiHandle | undefined;
/** The command each client's settings file runs on Stop, read back from that file. */
let hooks: Record<Client, string>;

const HARNESS = { claude: "claude_code", codex: "codex", antigravity: "antigravity" } as const;
const SESSION_ENV = { claude: "CLAUDE_CODE_SESSION_ID", codex: "CODEX_THREAD_ID", antigravity: "ANTIGRAVITY_CONVERSATION_ID" } as const;
/** Where each client looks for its user hooks, and where in that file its Stop command is. */
const SETTINGS: Record<Client, { file: string; stopCommands: (settings: Json) => string[] }> = {
  claude: { file: ".claude/settings.json", stopCommands: (s) => s.hooks.Stop.flatMap((group: Json) => group.hooks.map((hook: Json) => hook.command)) },
  codex: { file: ".codex/hooks.json", stopCommands: (s) => s.hooks.Stop.flatMap((group: Json) => group.hooks.map((hook: Json) => hook.command)) },
  antigravity: { file: ".gemini/config/hooks.json", stopCommands: (s) => s.staple.Stop.map((hook: Json) => hook.command) },
};
/** Each client's "you may stop", byte for byte. Claude Code and Codex read silence as that. */
const ALLOW = { claude: "", codex: "", antigravity: '{"decision":"allow"}\n' } as const;
const codeOf = (client: Client, session: string) => sessionRefOf(HARNESS[client], session).slice(-8);
const now = () => new Date().toISOString();

beforeEach(async () => {
  root = tempDir("session-usage-e2e");
  home = join(root, "staple-home");
  repo = join(root, "repo");
  mkdirSync(repo);
  // The server under test reads this process's environment; every child inherits it too.
  vi.stubEnv("HOME", root);
  vi.stubEnv("STAPLE_HOME", home);
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_GEMINI_DIR", "GEMINI_DIR", "GEMINI_HOME"]) vi.stubEnv(name, "");
  launcher = join(root, "bin", "staple");
  mkdirSync(dirname(launcher));
  writeFileSync(launcher, `#!/bin/sh\nexec ${[process.execPath, ...cliNodeArgs([])].map(shellQuote).join(" ")} "$@"\n`);
  chmodSync(launcher, 0o755);
  await git(repo, "init", "--quiet");
  await staple(["init", "--slug", "demo"]);
  const install = async (client: Client) => {
    const { command } = await staple(["run", "hook", "install", client, "--user", "--assist", "--staple", launcher]);
    const written = SETTINGS[client].stopCommands(JSON.parse(readFileSync(join(root, SETTINGS[client].file), "utf8")));
    expect(written).toEqual([command]);
    return written[0]!;
  };
  hooks = { claude: await install("claude"), codex: await install("codex"), antigravity: await install("antigravity") };
}, 60_000);

afterEach(() => {
  ui?.close();
  ui = undefined;
  vi.unstubAllEnvs();
  removeDir(root);
});

async function git(cwd: string, ...args: string[]): Promise<void> {
  const done = await spawnAsync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, env: bareEnv() });
  expect(done.status, done.stderr).toBe(0);
}

interface Where {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
}
const run = (args: string[], { cwd = repo, env = {}, input }: Where = {}) =>
  spawnAsync(launcher, args, { cwd, env: bareEnv({ STAPLE_HOME: home, STAPLE_AGENT: "worker", ...env }), input });
async function staple(args: string[], where?: Where): Promise<Json> {
  const done = await run([...args, "--json"], where);
  expect(done.status, done.stderr).toBe(0);
  return JSON.parse(done.stdout) as Json;
}
const newTicket = async (title: string) => String((await staple(["new", title])).identifier);

/** One agent CLI session: its shell checks out with the variable the CLI exports, and its Stop runs the installed hook. */
function agent(client: Client, session: string, { cwd = repo, name = "worker" }: { cwd?: string; name?: string } = {}) {
  const env = { [SESSION_ENV[client]]: session, STAPLE_AGENT: name };
  return {
    code: codeOf(client, session),
    checkout: (ref: string, ...flags: string[]) => staple(["checkout", ref, ...flags], { cwd, env }),
    /** Ends a turn. The answer is always "you may stop": only a reminder or a run says otherwise. */
    async stop(scan = true): Promise<void> {
      const payload = client === "antigravity"
        ? { hookEventName: "Stop", conversationId: session, workspacePaths: [cwd], terminationReason: "COMPLETED" }
        : { hook_event_name: "Stop", session_id: session, stop_hook_active: false, cwd };
      const cursor = join(home, "telemetry", `${client}-cursor.json`);
      const version = () => (existsSync(cursor) ? `${statSync(cursor).ino}:${statSync(cursor).mtimeMs}` : null);
      const before = version();
      const done = await spawnAsync("sh", ["-c", hooks[client]], { cwd, env: bareEnv({ STAPLE_HOME: home, ...env }), input: JSON.stringify(payload) });
      expect(done.status, done.stderr).toBe(0);
      expect(done.stdout).toBe(ALLOW[client]);
      if (!scan) return;
      // The hook has answered; its detached scan rewrites the cursor, then lets go of its lock.
      const lock = join(home, "telemetry", client === "claude" ? "claude-collect.lock" : "collect.lock");
      await vi.waitFor(() => {
        expect(version()).not.toBe(before);
        expect(existsSync(lock)).toBe(false);
      }, { timeout: 15_000, interval: 50 });
    },
  };
}

async function get(path: string): Promise<Json> {
  ui ??= startUiServer({ port: 0, hub: false, db: join(repo, ".staple", "staple.db") });
  if (!ui.server.listening) await once(ui.server, "listening");
  const { port } = ui.server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-staple-token": ui.token } });
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}
const sessionOf = async (ref: string) => (await get(`/api/issue?ref=${ref}`)).agentSession as Json;
const usage = () => get("/api/usage");
const usageOf = async (client: Client) => ((await usage()).agents as Json[]).find((row) => row.harness === HARNESS[client])!;
const hookStatus = async (client: Client) => (await staple(["run", "hook", "status", client])).providers[0] as Json;

const jsonl = (rows: readonly unknown[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
function append(path: string, ...rows: unknown[]): string {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, jsonl(rows));
  return path;
}
const transcript = (session: string) => join(root, ".claude", "projects", "-repo", `${session}.jsonl`);
/** 5 fresh, 12 cache reads, 3 cache writes and `output`: 20 + `output` tokens. */
const message = (sessionId: string, id: string, output: number) => ({
  type: "assistant", timestamp: now(), sessionId,
  message: { id, model: "opus", content: [{ type: "text", text: "private-prompt" }], usage: {
    input_tokens: 5, cache_read_input_tokens: 12, cache_creation_input_tokens: 3, output_tokens: output,
  } },
});
/** Claude Code's cumulative session cost, as it writes it: flat, with no timestamp of its own. */
const costState = (sessionId: string, totalCostUSD: number) => ({ type: "cost-state", sessionId, totalCostUSD, hasUnknownModelCost: false });
const nativeCost = (amount: number) => ({ amount, currency: "USD", costProvenance: "api_equivalent", sessionLifetime: true });

const rollout = (tree: "sessions" | "archived_sessions", session: string) =>
  join(root, ".codex", tree, ...(tree === "sessions" ? ["2026", "12", "24"] : []), `rollout-2026-12-24T10-00-00-${session}.jsonl`);
const sessionMeta = (id: string) => ({ type: "session_meta", timestamp: now(), payload: { id, cli_version: "1.0.0" } });
/** A cumulative counter and the plan limit beside it, as Codex logs them together. */
const tokenCount = (total: number) => ({ type: "event_msg", timestamp: now(), payload: {
  type: "token_count",
  info: { total_token_usage: { input_tokens: total - 2, output_tokens: 2, total_tokens: total } },
  rate_limits: { limit_id: "codex", primary: { used_percent: 12, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 }, secondary: null },
} });

const hostEvent = (event: Json) => JSON.stringify({ schemaVersion: 1, observedAt: now(), ...event });
const ingest = (payload: string) => run(["budget", "ingest", "--source", "host-usage", "--json"], { input: payload });

/** What this machine has stored, whatever capture says now. */
function stored() {
  const turns = join(home, "telemetry", "agent-turns.jsonl");
  const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
  try {
    const rows = (table: string) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }));
    return {
      requests: rows("usage_requests"), sessionCosts: rows("usage_session_costs"), samples: rows("budget_samples"),
      turns: existsSync(turns) ? readFileSync(turns, "utf8") : null,
    };
  } finally {
    db.close();
  }
}

it("takes a one-turn Claude worker from identified to connected, with its exact tokens and cost, and counts nothing twice", async () => {
  await staple(["budget", "capture", "on"]);
  const ref = await newTicket("One turn");
  const session = "private-claude-session";
  const worker = agent("claude", session);

  await worker.checkout(ref);
  expect(await sessionOf(ref)).toMatchObject({ state: "identified", assist: "on", provider: "Claude Code", code: worker.code, seen: null, usage: null });

  const file = append(transcript(session),
    message(session, "one", 1), message(session, "one", 30), message(session, "one", 30), message(session, "two", 10), costState(session, 1.25));
  // The parent's running cost already holds its subagent's, whose own later figure must not replace it.
  utimesSync(file, new Date(), new Date(Date.now() - 1000));
  append(join(root, ".claude", "projects", "-repo", session, "subagents", "agent-a.jsonl"), message(session, "child", 7), costState(session, 99));
  await worker.stop();

  // Three requests: 60 tokens of input and cache between them, and 30 + 10 + 7 of output.
  const tokens = { tokens: 107, inputTokens: 15, cacheReadTokens: 36, cacheWriteTokens: 9, outputTokens: 47 };
  const connected = { state: "connected", provider: "Claude Code", code: worker.code, seen: expect.any(String), reminders: false,
    usage: { ...tokens, shared: false, costs: [], sessionCost: nativeCost(1.25) } };
  const week = { ...tokens, costs: [nativeCost(1.25)], sessions7d: 1, models: ["opus"], measurementNote: null,
    activeTickets: [{ ref, title: "One turn", workspace: "demo" }] };
  expect(await sessionOf(ref)).toMatchObject(connected);
  expect(await usageOf("claude")).toMatchObject(week);
  expect(await usage()).toMatchObject({ ...tokens, costs: [nativeCost(1.25)] });

  // The next turn's scan, a scan that has lost its place, and a transcript written over again.
  await worker.stop();
  rmSync(join(home, "telemetry", "claude-cursor.json"));
  expect((await staple(["budget", "collect"])).claude).toMatchObject({ ingested: 2, failed: 0 });
  writeFileSync(file, readFileSync(file, "utf8") + readFileSync(file, "utf8"));
  await staple(["budget", "collect"]);
  expect(await sessionOf(ref)).toMatchObject(connected);
  expect(await usageOf("claude")).toMatchObject({ ...week, turns7d: 2 });

  expect(JSON.stringify([await get(`/api/issue?ref=${ref}`), await usage(), stored()])).not.toMatch(/private-|-repo/);
}, 60_000);

it("keeps parallel sessions in sibling worktrees each on their own ticket, and adds up their usage", async () => {
  await staple(["budget", "capture", "on"]);
  await git(repo, "add", ".");
  await git(repo, "commit", "--quiet", "-m", "start");
  const inWorktree = async (client: Client, name: string) => {
    const cwd = join(root, `tree-${name}`);
    await git(repo, "worktree", "add", "--quiet", cwd, "-b", name);
    return { ref: await newTicket(name), ...agent(client, `session-${name}`, { cwd, name }) };
  };
  const one = await inWorktree("claude", "one");
  const two = await inWorktree("claude", "two");
  const three = await inWorktree("codex", "three");
  const workers = [one, two, three];
  for (const worker of workers) await worker.checkout(worker.ref);
  const states = () => Promise.all(workers.map(async ({ ref }) => {
    const { state, code } = await sessionOf(ref);
    return [state, code];
  }));
  expect(await states()).toEqual(workers.map(({ code }) => ["identified", code]));

  append(transcript("session-one"), message("session-one", "a", 1), costState("session-one", 1));
  append(transcript("session-two"), message("session-two", "b", 2), costState("session-two", 2));
  append(rollout("sessions", "session-three"), sessionMeta("session-three"), tokenCount(40));
  await one.stop();
  expect(await states()).toEqual([["connected", one.code], ["identified", two.code], ["identified", three.code]]);
  await two.stop();
  expect(await states()).toEqual([["connected", one.code], ["connected", two.code], ["identified", three.code]]);
  await three.stop();
  expect(await states()).toEqual(workers.map(({ code }) => ["connected", code]));

  // Two sessions of one client are ordinary, and none of them had to be chosen or paired.
  const claude = await hookStatus("claude");
  expect(claude).toMatchObject({ state: "active", mode: "assist" });
  expect(claude.sessions.map((row: Json) => [row.code, row.connected, row.paired]).sort())
    .toEqual([[one.code, true, false], [two.code, true, false]].sort());
  expect(await hookStatus("codex")).toMatchObject({ state: "active", sessions: [{ code: three.code, connected: true }] });

  expect((await sessionOf(one.ref)).usage).toMatchObject({ tokens: 21, shared: false, sessionCost: { amount: 1 } });
  expect((await sessionOf(two.ref)).usage).toMatchObject({ tokens: 22, shared: false, sessionCost: { amount: 2 } });
  expect((await sessionOf(three.ref)).usage).toMatchObject({ tokens: 40, shared: false, costs: [], sessionCost: null });
  expect(await usageOf("claude")).toMatchObject({ tokens: 43, sessions7d: 2, turns7d: 2, costs: [nativeCost(3)] });
  expect(await usageOf("codex")).toMatchObject({ tokens: 40, sessions7d: 1, turns7d: 1, costs: [] });
  expect(await usage()).toMatchObject({ tokens: 83, costs: [nativeCost(3)] });
}, 60_000);

// This checks the result of two real concurrent Stops. The lock-edge tests in
// budget-collection force the precise interleaving during owner publication.
it("settles two sessions of one client that stop at the same moment, each on its own ticket", async () => {
  await staple(["budget", "capture", "on"]);
  const workers = await Promise.all(["left", "right"].map(async (name) => ({ name, ref: await newTicket(name), ...agent("codex", name, { name }) })));
  for (const [i, { name, ref, checkout }] of workers.entries()) {
    await checkout(ref);
    append(rollout("sessions", name), sessionMeta(name), tokenCount(30 + i));
  }
  // Every Codex scan logs one line, whether it read or found the lock taken, so both are over at two.
  const log = join(home, "logs", "budget-collect.log");
  const scans = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Json) : []);
  expect(scans()).toEqual([]);
  await Promise.all(workers.map(({ stop }) => stop(false)));
  await vi.waitFor(() => {
    expect(scans()).toHaveLength(2);
    expect(existsSync(join(home, "telemetry", "collect.lock"))).toBe(false);
  }, { timeout: 15_000, interval: 50 });
  expect(scans().flatMap((scan) => scan.errors)).toEqual([]);

  for (const [i, { ref, code }] of workers.entries()) {
    expect(await sessionOf(ref)).toMatchObject({ state: "connected", code, usage: { tokens: 30 + i, shared: false } });
  }
  expect((await hookStatus("codex")).sessions.map((row: Json) => [row.code, row.connected]).sort())
    .toEqual(workers.map(({ code }) => [code, true]).sort());
  expect(await usageOf("codex")).toMatchObject({ tokens: 61, sessions7d: 2, turns7d: 2 });
  expect(stored().requests.map((row) => [row.session_ref, row.total_tokens]).sort())
    .toEqual(workers.map(({ name }, i) => [sessionRefOf("codex", name), 30 + i]).sort());
}, 60_000);

it("shows a ticket finished before its session's first stop as ended, with the usage it was worked with", async () => {
  await staple(["budget", "capture", "on"]);
  const ref = await newTicket("Done in one turn");
  const session = "one-turn";
  const worker = agent("claude", session);
  await worker.checkout(ref);
  append(transcript(session), message(session, "a", 4), costState(session, 0.5));
  await staple(["checkpoint", ref, "--done", "all of it", "--next", "none", "--files", "none"]);
  await staple(["done", ref]);
  // Said after the ticket was let go, so it is the session's and not the ticket's.
  append(transcript(session), message(session, "b", 9));
  const ended = { state: "ended", assist: null, provider: "Claude Code", code: worker.code, seen: null };
  expect(await sessionOf(ref)).toMatchObject({ ...ended, usage: null });

  await worker.stop();
  expect(await sessionOf(ref)).toMatchObject({ ...ended, usage: { tokens: 24, outputTokens: 4, shared: false, sessionCost: nativeCost(0.5) } });
  expect((await hookStatus("claude")).sessions).toMatchObject([{ code: worker.code, connected: false }]);
  expect(await usageOf("claude")).toMatchObject({ tokens: 24 + 29, sessions7d: 1, turns7d: 1 });
}, 60_000);

it.each([
  // One attempt, worked by both sessions, so it holds what both spent on it.
  ["the same agent claims it again from a new session", "worker", [], 21 + 22 + 25],
  // The first attempt ended with the takeover. The new one holds the new session's work alone.
  ["another agent takes it over", "successor", ["--steal-if-stale", "0"], 25],
] as const)("leaves a ticket with its new session when the old one stops late: %s", async (_how, name, flags, tokens) => {
  await staple(["budget", "capture", "on"]);
  const ref = await newTicket("Handed over");
  const first = agent("claude", "first");
  const second = agent("claude", "second", { name });

  await first.checkout(ref);
  append(transcript("first"), message("first", "a", 1));
  await first.stop();
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: first.code, usage: { tokens: 21 } });

  await second.checkout(ref, ...flags);
  const waiting = { state: "identified", assist: "on", code: second.code, seen: null };
  expect(await sessionOf(ref)).toMatchObject(waiting);
  append(transcript("first"), message("first", "late", 2));
  await first.stop();
  expect(await sessionOf(ref)).toMatchObject(waiting);

  append(transcript("second"), message("second", "b", 5));
  await second.stop();
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: second.code, usage: { tokens, shared: false } });
  await first.stop();
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: second.code, usage: { tokens } });
  expect(await usageOf("claude")).toMatchObject({ tokens: 21 + 22 + 25, sessions7d: 2 });
}, 60_000);

it("keeps a session paired by hand on the ticket its agent claims again, until it is unpaired", async () => {
  const ref = await newTicket("Paired");
  const first = agent("claude", "first");
  const second = agent("claude", "second");
  await first.checkout(ref);
  await first.stop(false);
  const byCode = ["--provider", "claude", "--code", first.code];
  expect(await staple(["run", "hook", "pair", ref, ...byCode])).toMatchObject({ paired: true, code: first.code });

  await second.checkout(ref);
  await second.stop(false);
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: first.code });

  await staple(["run", "hook", "unpair", ...byCode]);
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: second.code });
}, 60_000);

it("counts an archived Codex rollout through a counter reset with no account linked, and stores no plan limit", async () => {
  await staple(["budget", "capture", "on"]);
  const ref = await newTicket("Archived");
  const session = "private-codex-session";
  const worker = agent("codex", session);
  await worker.checkout(ref);

  const live = append(rollout("sessions", session), sessionMeta(session), tokenCount(10), tokenCount(17));
  await worker.stop();
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", provider: "Codex CLI", code: worker.code, usage: { tokens: 17 } });

  // Codex moves a finished session's file. The counter then starts over at 3 and climbs to 9.
  const archived = rollout("archived_sessions", session);
  mkdirSync(dirname(archived), { recursive: true });
  renameSync(live, archived);
  append(archived, tokenCount(3), tokenCount(9));
  await worker.stop();
  expect(await staple(["budget", "collect"])).toMatchObject({ skippedReason: "no_codex_binding", scanned: 1, changed: 0, storedCount: 0, errors: [] });

  expect(await sessionOf(ref)).toMatchObject({ state: "connected", usage: { tokens: 17 + 6, shared: false } });
  expect(await usageOf("codex")).toMatchObject({ tokens: 17 + 6, sessions7d: 1 });
  expect((await usage()).planLimits).toBeNull();
  expect(stored().samples).toEqual([]);
  expect(JSON.stringify(stored())).not.toContain("private-");
}, 60_000);

it("connects an Antigravity conversation and shows the usage its host reports as an estimate", async () => {
  await staple(["budget", "capture", "on"]);
  const ref = await newTicket("Hosted");
  const session = "private-conversation";
  const worker = agent("antigravity", session);
  await worker.checkout(ref);
  expect(await sessionOf(ref)).toMatchObject({ state: "identified", assist: "on", provider: "Antigravity", code: worker.code });
  await worker.stop(false);
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", usage: null });

  const payload = hostEvent({ harness: "antigravity", sessionId: session, requestId: "one", model: "gemini-4",
    inputTokens: 25, cacheReadTokens: 40, outputTokens: 10, costAmount: 0.02, costCurrency: "USD", costProvenance: "model_priced" });
  // A host that retries sends the same bytes again.
  for (let i = 0; i < 2; i++) {
    const sent = await ingest(payload);
    expect(sent.status, sent.stderr).toBe(0);
    expect(JSON.parse(sent.stdout)).toEqual({ source: "host", storedCount: 1 });
    expect(stored().requests.map((row) => row.observed_at)).toEqual([JSON.parse(payload).observedAt]);
  }

  const cost = { amount: 0.02, currency: "USD", costProvenance: "model_priced" };
  const tokens = { tokens: 75, inputTokens: 25, cacheReadTokens: 40, outputTokens: 10 };
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: worker.code, usage: { ...tokens, shared: false, cost, costs: [cost], sessionCost: null } });
  expect(await usageOf("antigravity")).toMatchObject({ ...tokens, costs: [cost], hostUsage: true, turns7d: 1, models: ["gemini-4"] });
  expect(JSON.stringify(stored())).not.toContain("private-");
}, 60_000);

it("keeps currencies apart, stores nothing more and hides what it has once capture is off, and shows it again after", async () => {
  await staple(["budget", "capture", "on"]);
  const worker = agent("claude", "dollars");
  const ref = await newTicket("Two currencies");
  await worker.checkout(ref);
  append(transcript("dollars"), message("dollars", "a", 1), costState("dollars", 1.5));
  append(transcript("more-dollars"), message("more-dollars", "b", 2), costState("more-dollars", 2));
  await worker.stop();
  const euros = { harness: "opencode", sessionId: "euros", totalTokens: 30, costAmount: 4, costCurrency: "EUR", costProvenance: "reported" };
  for (const requestId of ["one", "two"]) expect((await ingest(hostEvent({ ...euros, requestId }))).status).toBe(0);
  expect((await ingest(hostEvent({ ...euros, sessionId: "other", requestId: "three", costAmount: 1, costCurrency: "USD" }))).status).toBe(0);

  const before = await usage();
  expect(before).toMatchObject({ capture: true, tokens: 21 + 22 + 90 });
  expect(before.costs).toHaveLength(3);
  expect(before.costs).toEqual(expect.arrayContaining([
    nativeCost(3.5), { amount: 8, currency: "EUR", costProvenance: "reported" }, { amount: 1, currency: "USD", costProvenance: "reported" },
  ]));

  const measured = await sessionOf(ref);
  expect(measured).toMatchObject({ state: "connected", usage: { tokens: 21, sessionCost: nativeCost(1.5) } });

  const kept = stored();
  expect([kept.requests.length, kept.sessionCosts.length]).toEqual([5, 2]);
  await staple(["budget", "capture", "off"]);
  append(transcript("dollars"), message("dollars", "c", 3), costState("dollars", 9));
  append(rollout("sessions", "quiet"), sessionMeta("quiet"), tokenCount(40));
  await worker.stop(false);
  await agent("codex", "quiet").stop(false);
  await staple(["budget", "collect"]);
  const refused = await ingest(hostEvent({ ...euros, requestId: "four" }));
  expect(refused.status).toBe(2);
  expect(refused.stderr).toContain("Enable budget capture");
  expect(stored()).toEqual(kept);
  expect(await usage()).toMatchObject({ capture: false, tokens: null, costs: [] });
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: worker.code, usage: null });

  // Nothing was deleted: turning capture on again shows the same figures before anything is collected.
  await staple(["budget", "capture", "on"]);
  expect((await sessionOf(ref)).usage).toEqual(measured.usage);
  // The stops above made Claude the latest agent, which only moves its cost up the list.
  const after = await usage();
  expect(after).toMatchObject({ capture: true, tokens: before.tokens });
  expect(after.costs).toHaveLength(before.costs.length);
  expect(after.costs).toEqual(expect.arrayContaining(before.costs));
  expect(stored()).toEqual(kept);
}, 60_000);

it("connects a session without ever storing usage while capture was never turned on", async () => {
  const ref = await newTicket("Private");
  const worker = agent("claude", "quiet");
  await worker.checkout(ref);
  append(transcript("quiet"), message("quiet", "a", 1), costState("quiet", 1));
  await worker.stop(false);
  await staple(["budget", "collect"]);
  expect(await sessionOf(ref)).toMatchObject({ state: "connected", code: worker.code, usage: null });
  expect(stored()).toEqual({ requests: [], sessionCosts: [], samples: [], turns: null });
}, 60_000);
