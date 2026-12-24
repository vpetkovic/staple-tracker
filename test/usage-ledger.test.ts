import { spawnSync } from "node:child_process";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { readUsageLedger, recordUsageRequests, recordUsageSessionCosts, requestKeyOf } from "../src/core/telemetry/usage-ledger.js";
import { ingestHostUsage } from "../src/core/telemetry/sources/host-usage.js";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HUB_TARGET, migrateHub } from "../src/core/schema.js";
import { recordAcpUsage } from "../src/core/telemetry/acp-usage.js";
import { setBudgetCapture } from "../src/core/telemetry/budget-config.js";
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
  vi.unstubAllEnvs();
  removeDir(home);
});

it.each([0, 10])("creates the request and snapshot tables from version %i", (version) => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of HUB_TARGET.migrations.slice(0, version)) migration.up(db);
    if (version) db.exec("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version','10')");
    migrateHub(db);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'usage_%'").all()).toHaveLength(2);
    expect(db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value).toBe("11");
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
  type: "cost-state", sessionId, timestamp: stamp(amount), costState: { totalCostUSD: amount, hasUnknownModelCost: unknown },
});
function fixture(dir: string, file: string, ...rows: unknown[]) {
  const path = join(home, dir);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, file), jsonl(...rows));
  return join(path, file);
}
const projects = ".claude/projects/private-workspace";

it("deduplicates streaming messages and reads subagents without adding their snapshot to the parent's", () => {
  const file = fixture(projects, "main.jsonl", assistant(1), assistant(4), assistant(2), price(1));
  fixture(join(projects, sessionId, "subagents"), "agent.jsonl", assistant(2, "child"), price(20));
  expect(collect().claude).toMatchObject({ changed: 2, ingested: 2 });
  expect(collect().claude?.changed).toBe(0);
  appendFileSync(file, jsonl(assistant(5), price(3), price(2), price(4, true), price(-1)));
  expect(collect().claude?.ingested).toBe(1);
  const ledger = readUsageLedger(home);
  expect(ledger.requests).toHaveLength(2);
  expect(ledger.sessionCosts).toMatchObject([{ sessionRef, costAmount: 3, costProvenance: "api_equivalent" }]);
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
  for (const patch of [{ schemaVersion: 2 }, { totalTokens: -1 }, { costAmount: 12 }, { prompt: "secret" }, { observedAt: "today" }, { model: "/private/path" }]) {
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
const explicit = { type: "event_msg", timestamp: stamp(2), payload: { type: "token_usage_record", response_id: requestId, model: "gpt-5",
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
