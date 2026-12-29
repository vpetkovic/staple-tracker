import { createHash } from "node:crypto";
import { AcpBridge } from "../src/core/acp.js";
import { recordAgentTurn } from "../src/core/telemetry/agent-turns.js";
import { attemptUsage } from "../src/core/telemetry/attempt-usage.js";
import { spawnSync } from "node:child_process";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { readUsageLedger, recordUsageRequests, recordUsageSessionCosts, requestKeyOf } from "../src/core/telemetry/usage-ledger.js";
import { ingestHostUsage } from "../src/core/telemetry/sources/host-usage.js";
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HUB_TARGET, migrateHub } from "../src/core/schema.js";
import { readAcpWindow, recordAcpUsage } from "../src/core/telemetry/acp-usage.js";
import { bindBudgetSource, setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { collectBudget } from "../src/core/telemetry/collection/service.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { readUsage } from "../src/core/telemetry/read-usage.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";

let home: string;
beforeEach(() => {
  home = tempDir("usage-ledger");
  vi.stubEnv("HOME", home);
  vi.stubEnv("STAPLE_HOME", home);
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, ".claude"));
  setBudgetCapture(home, true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  removeDir(home);
});

it.each([0, 10, 11])("creates the request and snapshot tables from version %i", (version) => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of HUB_TARGET.migrations.slice(0, version)) migration.up(db);
    if (version) {
      db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version',?)").run(String(version));
      if (version === 11) db.prepare("INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,total_tokens) VALUES (?,?,?,?,?,?)")
        .run("a".repeat(64), "codex", sessionRef, stamp(0), "host", 17);
      const insert = db.prepare(`INSERT INTO acp_usage
        (session_ref, harness, observed_at, context, cost, last_turn, reported_turns, total_tokens) VALUES (?,?,?,?,?,?,?,?)`);
      insert.run(sessionRef, "claude_code", stamp(0), '{"used":7,"size":100}', '{"amount":3,"currency":"USD"}',
        '{"inputTokens":5,"outputTokens":2,"totalTokens":7}', 2, 14);
      insert.run(sessionRefOf("codex", sessionId), "codex", stamp(1), null, null, null, 0, null);
    }
    const before = version ? db.prepare("SELECT * FROM acp_usage ORDER BY session_ref").all() : [];
    migrateHub(db);
    expect(db.prepare("SELECT * FROM acp_usage ORDER BY session_ref").all()).toEqual(before);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'usage_%'").all()).toHaveLength(2);
    expect(db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value).toBe("12");
    if (version === 11) expect(db.prepare("SELECT * FROM usage_requests").get()).toMatchObject({
      total_tokens: 17, provider_id: null, account_id: null, workspace_slug: null,
    });
    for (const column of ["account", "workspace"]) {
      expect(db.prepare(`PRAGMA index_info(usage_requests_${column}_idx)`).all().map(r => r.name))
        .toEqual([column === "account" ? "account_id" : "workspace_slug", "observed_at"]);
    }
    expect(() => db.exec("INSERT INTO analytics_account_mappings(discovered_key,account_id,billing_mode,updated_at) VALUES ('x','x','other','now')")).toThrow(/CHECK/);
  } finally { db.close(); }
});

it("counts every legacy ACP session, including sessions beyond the display page", () => {
  for (let i = 0; i < 102; i++) {
    const ref = sessionRefOf("codex", String(i));
    recordAcpUsage(home, "codex", ref, { usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } });
    recordAcpUsage(home, "codex", ref, { snapshot: { cost: { amount: 1, currency: i % 2 ? "USD" : "EUR" } } });
  }
  const agent = readUsage(home, { autoProbe: false }).agents.find(a => a.harness === "codex");
  expect(agent).toMatchObject({ sessions7d: 102, tokens: 510 });
  expect(agent?.costs).toEqual(expect.arrayContaining(["USD", "EUR"].map(currency => ({ currency, amount: 51, costProvenance: "reported", sessionLifetime: true }))));
});

const stamp = (minute: number) => new Date(Date.UTC(2026, 11, 23, 12, minute)).toISOString();
const sessionId = "private-session";
const requestId = "private-request";
const sessionRef = sessionRefOf("claude_code", sessionId);
const event = { schemaVersion: 1, harness: "claude_code", sessionId, requestId, observedAt: stamp(0), totalTokens: 7 };
const collect = () => collectBudget({}, { home });
const view = () => readUsage(home, { now: new Date(stamp(30)), autoProbe: false });
const jsonl = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
const assistant = (output: number, id = requestId) => ({
  type: "assistant", timestamp: stamp(output), sessionId,
  message: { id, model: "sonnet", content: "private-prompt", usage: {
    input_tokens: 5, cache_read_input_tokens: 12, cache_creation_input_tokens: 3, output_tokens: output,
  } },
});
const price = (amount: number, unknown = false) => ({
  type: "cost-state", sessionId, totalCostUSD: amount, hasUnknownModelCost: unknown,
});
function fixture(dir: string, file: string, ...rows: unknown[]) {
  const path = join(home, dir);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, file), jsonl(...rows));
  utimesSync(join(path, file), new Date(stamp(1)), new Date(stamp(1)));
  return join(path, file);
}
const projects = ".claude/projects/private-workspace";

it("deduplicates streaming messages and reads subagents without adding their snapshot to the parent's", () => {
  const file = fixture(projects, "main.jsonl", assistant(1), assistant(4), { ...assistant(2), timestamp: stamp(5) }, price(1));
  fixture(join(projects, sessionId, "subagents"), "agent.jsonl", assistant(2, "child"), price(20));
  expect(collect().claude).toMatchObject({ changed: 2, ingested: 2 });
  expect(collect().claude?.changed).toBe(0);
  expect(view()).toMatchObject({ tokens: 46, outputTokens: 6 });
  appendFileSync(file, jsonl(assistant(5), price(2), price(3), price(-1)));
  utimesSync(file, new Date(stamp(8)), new Date(stamp(8)));
  expect(collect().claude?.ingested).toBe(1);
  const ledger = readUsageLedger(home);
  expect(ledger.requests).toHaveLength(2);
  expect(ledger.sessionCosts).toMatchObject([{ sessionRef, observedAt: stamp(8), costAmount: 3, costProvenance: "api_equivalent" }]);
  expect(view()).toMatchObject({ tokens: 47, inputTokens: 10, outputTokens: 7, cacheReadTokens: 24, cacheWriteTokens: 6,
    costs: [{ amount: 3, currency: "USD", costProvenance: "api_equivalent", sessionLifetime: true }] });
  const stored = JSON.stringify(ledger) + readFileSync(join(home, "telemetry", "claude-cursor.json"), "utf8");
  expect(stored).not.toMatch(/private-|projects|\.jsonl/);
});

it("accepts strict v1 host events via stdin, hashes identifiers and prefers host over ACP and native replay", () => {
  fixture(projects, "main.jsonl", assistant(6), price(1));
  collect();
  const native = readUsageLedger(home).requests[0]!;
  expect(native.requestKey).toBe(requestKeyOf(event.harness, sessionRef, requestId));
  recordUsageRequests(home, [{ ...native, source: "acp", totalTokens: 17 }]);
  expect(view().tokens).toBe(17);
  const cli = spawnSync(process.execPath, cliNodeArgs(["budget", "ingest", "--source", "host-usage", "--json"]), {
    input: JSON.stringify({ ...event, costAmount: 0.5, costCurrency: "USD", costProvenance: "reported" }),
    cwd: home, env: bareEnv({ HOME: home, STAPLE_HOME: home }), encoding: "utf8",
  });
  expect(cli.status, cli.stderr).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({ storedCount: 1 });
  recordUsageRequests(home, [native, { ...native, source: "acp" }]);
  expect(view()).toMatchObject({ tokens: 7, costs: [{ amount: 0.5, currency: "USD", costProvenance: "reported" }] });
  expect(JSON.stringify(readUsageLedger(home))).not.toContain("private-");
  for (const patch of [{ schemaVersion: 3 }, { totalTokens: -1 }, { costAmount: 12 }, { prompt: "secret" }, { observedAt: "today" }, { model: "/private/path" }]) {
    expect(() => ingestHostUsage(home, () => JSON.stringify({ ...event, ...patch }))).toThrow(/schemaVersion/);
  }
});

it("keeps the seven UTC days, currencies and provenance separate and is silent with capture off", () => {
  for (const [i, minute] of [-11000, 0, 1, 2, 40].entries()) {
    ingestHostUsage(home, () => JSON.stringify({ ...event, observedAt: stamp(minute), requestId: String(i),
      costAmount: 1, costCurrency: i === 1 ? "GBP" : "USD", costProvenance: i === 2 ? "model_priced" : "reported" }));
  }
  recordUsageSessionCosts(home, [{ harness: "codex", source: "acp", sessionRef: "a".repeat(16), currency: "USD",
    observedAt: stamp(-11000), costAmount: 900, costProvenance: "reported" }]);
  expect(view().tokens).toBe(21);
  expect(view().costs).toEqual([
    { amount: 1, currency: "GBP", costProvenance: "reported" },
    { amount: 1, currency: "USD", costProvenance: "model_priced" },
    { amount: 1, currency: "USD", costProvenance: "reported" },
  ]);
  expect(readUsageLedger(home, { sessionRefs: [sessionRef], sinceIso: stamp(1), untilIso: stamp(1) }).requests).toHaveLength(1);
  setBudgetCapture(home, false);
  const stdin = vi.fn();
  expect(() => ingestHostUsage(home, stdin)).toThrow();
  expect(stdin).not.toHaveBeenCalled();
  fixture(projects, "main.jsonl", assistant(1));
  expect(collect().claude?.scanned).toBe(0);
  expect(view()).toMatchObject({ tokens: null, costs: [], sessions: [] });
  expect(readUsageLedger(home)).toEqual({ requests: [], sessionCosts: [] });
});

const meta = (id: string, parent?: string) => ({ type: "session_meta", timestamp: stamp(0), payload: { id, forked_from_id: parent } });
const cumulative = (minute: number, total: number) => ({ type: "event_msg", timestamp: stamp(minute),
  payload: { type: "token_count", info: { total_token_usage: { total_tokens: total } } } });
const explicit = { type: "token_usage_record", timestamp: stamp(2), payload: { response_id: requestId, model: "gpt-5",
  usage: { input_tokens: 12, cached_input_tokens: 8, output_tokens: 5, reasoning_output_tokens: 3, total_tokens: 17 } } };

it("collects unbound archived Codex records once alongside their cumulative mirrors", () => {
  fixture(".codex/archived_sessions", "rollout-private-session.jsonl", meta(sessionId), explicit, explicit, cumulative(3, 17));
  expect(collect()).toMatchObject({ skippedReason: "no_codex_binding", ingested: 1, storedCount: 0 });
  expect(collect().changed).toBe(0);
  const ledger = readUsageLedger(home);
  expect(ledger.requests).toMatchObject([{ requestKey: requestKeyOf("codex", sessionRefOf("codex", sessionId), requestId),
    inputTokens: 4, cacheReadTokens: 8, outputTokens: 5, reasoningTokens: 3, totalTokens: 17, model: "gpt-5" }]);
  expect(readFileSync(join(home, "telemetry", "codex-cursor.json"), "utf8")).not.toMatch(/private-|\.jsonl/);
});

it("resumes cumulative deltas, rebases a counter reset, and replaces rewritten history without duplicating fork copies", () => {
  const file = fixture(".codex/sessions", "rollout-a.jsonl", meta("a"), cumulative(1, 10), cumulative(2, 17));
  fixture(".codex/sessions", "rollout-b.jsonl", meta("b", "a"), cumulative(0, 17), cumulative(3, 20));
  collect();
  expect(view().tokens).toBe(20);
  appendFileSync(file, jsonl(cumulative(4, 17), cumulative(5, 2), cumulative(6, 8)));
  expect(collect().files[0]?.mode).toBe("tail");
  expect(view().tokens).toBe(26);
  writeFileSync(file, jsonl(meta("a"), cumulative(1, 9), cumulative(3, 14)));
  expect(collect().files[0]?.mode).toBe("full");
  expect(view().tokens).toBe(17);
});

it("runs a detached provider-only collection after a real Stop delivery", async () => {
  fixture(projects, "main.jsonl", assistant(1));
  fixture(".codex/sessions", "rollout-a.jsonl", meta("a"), cumulative(1, 10));
  const cli = spawnSync(process.execPath, cliNodeArgs(["run", "hook", "claude-stop"]), {
    input: JSON.stringify({ session_id: sessionId, hook_event_name: "Stop", cwd: home }),
    cwd: home, env: bareEnv({ HOME: home, STAPLE_HOME: home }), encoding: "utf8",
  });
  expect(cli.status, cli.stderr).toBe(0);
  await vi.waitFor(() => expect(readFileSync(join(home, "telemetry", "claude-cursor.json"), "utf8")).toContain("completeBytes"), { timeout: 5000 });
  expect(readUsageLedger(home).requests).toMatchObject([{ totalTokens: 21 }]);
});

it("keeps a current context patch from bringing old ACP tokens into this week", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(stamp(-11000)));
    recordAcpUsage(home, "claude_code", sessionRef, { usage: { totalTokens: 80, inputTokens: 75, outputTokens: 5 } }, { requestId });
    vi.setSystemTime(new Date(stamp(2)));
    recordAcpUsage(home, "claude_code", sessionRef, { snapshot: { size: 400, used: 50 } });
    expect(view()).toMatchObject({ tokens: null, sessions: [{ totalTokens: 80, context: { size: 400, used: 50 } }] });
  } finally { vi.useRealTimers(); }
});

it("rolls back a whole batch on an unhashed identity and fails open when the hub is unavailable", () => {
  ingestHostUsage(home, () => JSON.stringify(event));
  const row = readUsageLedger(home).requests[0]!;
  expect(recordUsageRequests(home, [{ ...row, totalTokens: 900 }, { ...row, requestKey: requestId }])).toBe(false);
  expect(readUsageLedger(home).requests).toMatchObject([{ totalTokens: 7 }]);
  expect(recordUsageRequests(home, [{ ...row, sessionRef: sessionId }])).toBe(false);
  const broken = join(home, "broken");
  mkdirSync(join(broken, "hub.db"), { recursive: true });
  setBudgetCapture(broken, true);
  expect(recordUsageRequests(broken, [row])).toBe(false);
  expect(readUsageLedger(broken)).toEqual({ requests: [], sessionCosts: [] });
});

function bridgeTurn(harness: string, totalTokens: number, usageId?: string) {
  const bridge = new AcpBridge(home, { harness });
  try {
    bridge.request(JSON.stringify({ method: "session/new", id: "1", params: {} }));
    bridge.observe(JSON.stringify({ id: "1", result: { sessionId } }));
    bridge.request(JSON.stringify({ method: "session/prompt", id: "2", params: { sessionId } }));
    const usage = { requestId: usageId, inputTokens: totalTokens - 5, outputTokens: 5, totalTokens };
    bridge.observe(JSON.stringify({ id: "2", result: { usage } }));
  } finally { bridge.close(); }
}

it.each([["claude_code", 220], ["codex", 100]] as const)("counts native %s requests once alongside an ACP turn", (harness, total) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(stamp(3)));
  bridgeTurn(harness, total);
  if (harness === "claude_code") {
    fixture(projects, "main.jsonl", ...["first", "second"].map(id => ({ ...assistant(90, id), timestamp: stamp(1) })));
  } else {
    fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId),
      { ...explicit, payload: { response_id: requestId, usage: { total_tokens: 100 } } });
  }
  collect();
  expect(readUsageLedger(home).requests.some(r => r.source === "acp")).toBe(true);
  expect(view()).toMatchObject({ tokens: total, cacheReadTokens: harness === "claude_code" ? 24 : null });
});

it("uses provider request ids or fresh ids across v1 reconnects that reuse string RPC id 2", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(stamp(3)));
  bridgeTurn("codex", 100);
  bridgeTurn("codex", 100);
  expect(view().tokens).toBe(200);
  bridgeTurn("codex", 30, requestId);
  bridgeTurn("codex", 30, requestId);
  expect(view().tokens).toBe(230);
  expect(readUsageLedger(home).requests.map(r => r.requestKey)).toContain(requestKeyOf("codex", sessionRefOf("codex", sessionId), requestId));
});

it("prefers host tokens over ACP and synthetic Codex deltas, and ACP over deltas alone", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(stamp(3)));
  fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId), cumulative(1, 50), cumulative(2, 100));
  collect();
  bridgeTurn("codex", 90);
  expect(view().tokens).toBe(90);
  ingestHostUsage(home, () => JSON.stringify({ ...event, harness: "codex" }));
  expect(view().tokens).toBe(7);
});

it("prefers host requests to cumulative Codex tokens without a bridge", () => {
  fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId), cumulative(1, 100));
  collect();
  ingestHostUsage(home, () => JSON.stringify({ ...event, harness: "codex" }));
  expect(view().tokens).toBe(7);
});

it("keeps distinct host and explicit Codex requests while dropping cumulative fallback", () => {
  fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId), cumulative(1, 100), explicit);
  collect();
  ingestHostUsage(home, () => JSON.stringify({ ...event, requestId: "another", harness: "codex" }));
  expect(view().tokens).toBe(24);
});

it.each(["hook", "acp"] as const)("does not add %s turns on top of measured requests", source => {
  ingestHostUsage(home, () => JSON.stringify(event));
  recordAgentTurn(home, { source, harness: event.harness, sessionRef, endedAt: stamp(2), totalTokens: 40 });
  expect(view().tokens).toBe(7);
});

it("does not add legacy ACP session totals on top of measured requests", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(stamp(3)));
  recordAcpUsage(home, event.harness, sessionRef, { usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } });
  ingestHostUsage(home, () => JSON.stringify(event));
  expect(readAcpWindow(home, stamp(0)).legacy.has(sessionRef)).toBe(true);
  expect(view().tokens).toBe(7);
});

it("excludes sessions with just an ACP ledger snapshot from legacy fallback", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(stamp(3)));
  recordAcpUsage(home, event.harness, sessionRef, { usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } });
  recordAcpUsage(home, event.harness, sessionRef, { snapshot: { cost: { amount: 2, currency: "USD" } } }, {});
  expect(readAcpWindow(home, stamp(0)).legacy.has(sessionRef)).toBe(false);
  expect(view()).toMatchObject({ tokens: null, costs: [{ amount: 2 }] });
});

const hostPrice = { ...event, totalTokens: undefined, costAmount: 27, costCurrency: "EUR", costProvenance: "reported" };
it.each([true, false])("merges cost-only host events with native tokens and model (host first %s)", hostFirst => {
  const host = () => ingestHostUsage(home, () => JSON.stringify(hostPrice));
  if (hostFirst) host();
  fixture(projects, "main.jsonl", assistant(4), price(30));
  collect();
  if (!hostFirst) host();
  expect(readUsageLedger(home).requests).toMatchObject([{ source: "host", model: "sonnet", inputTokens: 5,
    cacheReadTokens: 12, cacheWriteTokens: 3, outputTokens: 4, totalTokens: 24, costAmount: 27, costCurrency: "EUR", costProvenance: "reported" }]);
  expect(view().costs).toEqual([{ amount: 27, currency: "EUR", costProvenance: "reported" }]);
  ingestHostUsage(home, () => JSON.stringify(event));
  expect(view()).toMatchObject({ tokens: 7, cacheReadTokens: null, costs: [{ amount: 27 }] });
});

it("keeps the lifetime snapshot until every request is priced, even across currencies", () => {
  fixture(projects, "main.jsonl", assistant(4), assistant(5, "second"), price(30));
  collect();
  ingestHostUsage(home, () => JSON.stringify({ ...hostPrice, totalTokens: 7 }));
  expect(view()).toMatchObject({ tokens: 32, cacheReadTokens: 12, costs: [{ amount: 30, currency: "USD", sessionLifetime: true }] });
  ingestHostUsage(home, () => JSON.stringify({ ...hostPrice, requestId: "second", costAmount: 0 }));
  expect(view().costs).toEqual([{ amount: 27, currency: "EUR", costProvenance: "reported" }]);
});

it("keeps the first Claude session's ownership when a fork copies two messages", () => {
  const original = ["one", "two"].map(id => ({ ...assistant(90, id), timestamp: stamp(1) }));
  fixture(projects, "original.jsonl", ...original);
  collect();
  fixture(projects, "fork.jsonl", ...[...original, { ...assistant(90, "three"), timestamp: stamp(3) }]
    .map(row => ({ ...row, sessionId: "fork" })));
  collect();
  expect(view().tokens).toBe(330);
  const owned = readUsageLedger(home, { sessionRefs: [sessionRef] }).requests;
  expect(owned).toHaveLength(2);
  expect(owned.map(r => r.requestKey)).toContain(createHash("sha256").update("claude_code:one").digest("hex"));
});

it("clears a native session cost when a later flat snapshot includes an unknown model", () => {
  const file = fixture(projects, "main.jsonl", price(3));
  collect();
  expect(readUsageLedger(home).sessionCosts).toMatchObject([{ costAmount: 3, observedAt: stamp(1) }]);
  appendFileSync(file, jsonl(price(40, true)));
  utimesSync(file, new Date(stamp(2)), new Date(stamp(2)));
  collect();
  expect(readUsageLedger(home).sessionCosts).toEqual([]);
});

it("keeps a fork's own deltas when the integer rate limit is unchanged", () => {
  const parent = "12345678-1234-1234-1234-123456789012";
  const reading = (minute: number, total: number) => {
    const row = cumulative(minute, total);
    return { ...row, payload: { ...row.payload, rate_limits: { limit_id: "codex", primary: { used_percent: 12 } } } };
  };
  fixture(".codex/sessions", `rollout-${parent}.jsonl`, meta(parent), reading(-1, 1000));
  fixture(".codex/sessions", "rollout-fork.jsonl", meta("child", parent), reading(0, 1000), reading(2, 101000));
  collect();
  expect(view().tokens).toBe(101000);
});

it("uses the first inherited counter as a fork baseline even outside the opening burst", () => {
  fixture(".codex/sessions", "rollout-fork.jsonl", meta("fork", "missing"), cumulative(2, 9000), cumulative(3, 9100));
  collect();
  expect(view().tokens).toBe(100);
});

it("keeps pre-upgrade cumulative usage and suppresses mirrors from the first explicit record on replay and tail reads", () => {
  const file = fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId), cumulative(1, 9000));
  collect();
  const record = { ...explicit, payload: { response_id: requestId, usage: { total_tokens: 100 } } };
  appendFileSync(file, jsonl(record, cumulative(3, 9100)));
  expect(collect().files[0]?.mode).toBe("tail");
  expect(view().tokens).toBe(9100);
  appendFileSync(file, jsonl(cumulative(4, 9200)));
  collect();
  expect(view().tokens).toBe(9100);
  writeFileSync(file, jsonl(meta(sessionId), cumulative(1, 9000), record, cumulative(3, 9100)));
  expect(collect().files[0]?.mode).toBe("full");
  expect(view().tokens).toBe(9100);
});

it("separates lifetime cost from consecutive attempts and tests overlap at the request instant", () => {
  const first = { id: "first", startedAt: stamp(0), endedAt: stamp(3) };
  const second = { id: "second", startedAt: stamp(5), endedAt: stamp(7) };
  const snapshot = (minute: number) => recordUsageSessionCosts(home, [{ harness: event.harness, sessionRef,
    source: "claude_transcript", observedAt: stamp(minute), costAmount: minute, currency: "USD", costProvenance: "api_equivalent" }]);
  ingestHostUsage(home, () => JSON.stringify({ ...event, observedAt: stamp(1), costAmount: 1, costCurrency: "USD", costProvenance: "reported" }));
  snapshot(2);
  const read = () => attemptUsage(home, first, [sessionRef]);
  expect(read()).toMatchObject({ tokens: 7, cost: { amount: 1 }, sessionCost: { amount: 2 } });
  ingestHostUsage(home, () => JSON.stringify({ ...event, observedAt: stamp(6), requestId: "later" }));
  snapshot(6);
  const db = new DatabaseSync(join(home, "hub.db"));
  try {
    const put = db.prepare("INSERT INTO attempt_presence(workspace, attempt_id, session_refs, started_at, ended_at) VALUES ('test',?,?,?,?)");
    for (const a of [first, second]) put.run(a.id, JSON.stringify([sessionRef]), a.startedAt, a.endedAt);
    expect(read()).toMatchObject({ tokens: 7, cost: { amount: 1 }, shared: false, observedAt: stamp(1), sessionCost: { amount: 6 } });
    expect(attemptUsage(home, second, [sessionRef])).toMatchObject({ tokens: 7, costs: [], cost: null, shared: false, sessionCost: { amount: 6 } });
    put.run("overlap", JSON.stringify([sessionRef]), stamp(1), stamp(2));
    expect(read()?.shared).toBe(true);
    db.exec("DROP TABLE attempt_presence");
    expect(read()).toMatchObject({ tokens: 7, shared: false });
  } finally { db.close(); }
});

it("accepts optional v2 host attribution and preserves it across legacy replays", () => {
  ingestHostUsage(home, () => JSON.stringify(event));
  expect(readUsageLedger(home).requests[0]).toMatchObject({ providerId: null, accountId: null, workspaceSlug: null });
  const binding = { providerId: "openai", accountId: "team", workspaceSlug: "repo" };
  ingestHostUsage(home, () => JSON.stringify({ ...event, schemaVersion: 2, ...binding }));
  ingestHostUsage(home, () => JSON.stringify({ ...event, observedAt: stamp(2) }));
  ingestHostUsage(home, () => JSON.stringify({ ...event, schemaVersion: 2, requestId: "other" }));
  expect(readUsageLedger(home).requests).toMatchObject([{ accountId: null }, binding]);
  expect(() => ingestHostUsage(home, () => JSON.stringify({ ...event, schemaVersion: 1, ...binding }))).toThrow(/schemaVersion|providerId|accountId/);
  expect(() => ingestHostUsage(home, () => JSON.stringify({ ...event, schemaVersion: 2, accountId: "private@example.com" }))).toThrow(/schemaVersion/);
});

it("binds native and ACP requests only to matching local attempts at observation time", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(stamp(2)));
  const db = new DatabaseSync(join(home, "hub.db"));
  try {
    migrateHub(db);
    const add = db.prepare("INSERT INTO attempt_presence(workspace,attempt_id,provider,account_ref,session_refs,started_at,ended_at) VALUES (?,?,?,?,?,?,?)");
    const refs = JSON.stringify([sessionRef, sessionRefOf("codex", sessionId), sessionRefOf("other", sessionId)]);
    add.run("repo", "1", "provider", "seat", refs, stamp(0), stamp(4));
    add.run("other", "2", "provider", "other", refs, stamp(3), null);
  } finally { db.close(); }
  fixture(projects, "main.jsonl", assistant(1), assistant(3, "shared"));
  fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId), explicit);
  collect();
  recordAcpUsage(home, "other", sessionRefOf("other", sessionId), { usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }, { requestId });
  const rows = readUsageLedger(home).requests;
  expect(rows).toHaveLength(4);
  for (const row of rows.slice(0, 3)) expect(row).toMatchObject({ workspaceSlug: "repo", providerId: "provider", accountId: "seat" });
  expect(rows[3]).toMatchObject({ workspaceSlug: null, accountId: null });
});

it("uses explicit directory bindings without rewriting a captured account when a home is rebound", () => {
  bindBudgetSource(home, { source: "claude_code_statusline", account: "design", configDir: join(home, ".claude") });
  const codex = { source: "codex_rollout" as const, codexHome: join(home, ".codex") };
  bindBudgetSource(home, { ...codex, account: "engineering" });
  fixture(projects, "main.jsonl", assistant(1));
  fixture(".codex/sessions", "rollout-a.jsonl", meta(sessionId), explicit);
  collect();
  const expected = [{ providerId: "anthropic", accountId: "design" }, { providerId: "openai", accountId: "engineering" }];
  expect(readUsageLedger(home).requests).toMatchObject(expected);
  bindBudgetSource(home, { ...codex, account: "other" });
  collect();
  expect(readUsageLedger(home).requests).toMatchObject(expected);
});

it("can read an existing v11 ledger before the first writable hub open", () => {
  const db = new DatabaseSync(join(home, "hub.db"));
  try {
    for (const migration of HUB_TARGET.migrations.slice(0, 11)) migration.up(db);
    db.prepare("INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,total_tokens) VALUES (?,?,?,?,?,?)")
      .run("a".repeat(64), "claude_code", sessionRef, stamp(1), "host", 15);
    expect(readUsageLedger(home).requests).toMatchObject([{ totalTokens: 15 }]);
    expect(db.prepare("SELECT 1 FROM pragma_table_info('usage_requests') WHERE name='account_id'").get()).toBeUndefined();
  } finally { db.close(); }
});
