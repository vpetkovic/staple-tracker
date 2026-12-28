/**
 * Which session a write is recorded under: the resolver's precedence, and the same rule through
 * `staple checkout`, `comment` and `checkpoint` and their MCP twins against one scratch home.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attemptOptionsFrom } from "../src/commands/attempt.js";
import { providerIndependence } from "../src/core/flows/independence.js";
import { envSessionIdentity, identityOptions, sessionStamp } from "../src/core/session-identity.js";
import { assertAttemptOptions } from "../src/core/telemetry/attempts.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { acpEnv } from "./fixtures/acp.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RAW = "raw-private-session";

describe("the session an environment names", () => {
  it.each([
    ["claude_code", { CLAUDE_CODE_SESSION_ID: RAW }],
    ["codex", { CODEX_THREAD_ID: RAW }],
    ["codex", { CODEX_SESSION_ID: RAW }],
    ["codex", { CODEX_THREAD_ID: RAW, CODEX_SESSION_ID: RAW }],
    ["antigravity", { ANTIGRAVITY_CONVERSATION_ID: RAW }],
    ["gemini", { GEMINI_SESSION_ID: ` ${RAW} ` }],
  ])("is %s's, hashed as its stop hook hashes it", (harness, env) => {
    expect(envSessionIdentity(env)).toEqual({ harness, sessionRef: sessionRefOf(harness, RAW) });
  });

  it.each([
    ["nothing is exported", {}],
    ["the variable is blank", { CLAUDE_CODE_SESSION_ID: "  " }],
    ["only the host app's thread is known", { T3CODE_THREAD_ID: "thread:1" }],
    ["Codex's two names disagree", { CODEX_THREAD_ID: "one", CODEX_SESSION_ID: "two" }],
    ["one agent runs inside another", { CLAUDE_CODE_SESSION_ID: RAW, CODEX_THREAD_ID: "inner" }],
    ["a disagreeing Codex runs inside Claude Code", { CLAUDE_CODE_SESSION_ID: RAW, CODEX_THREAD_ID: "one", CODEX_SESSION_ID: "two" }],
  ])("is unknown when %s", (_why, env) => {
    expect(envSessionIdentity(env)).toBeUndefined();
    expect(identityOptions({}, { env })).toEqual({});
  });
});

describe("the provider of an Antigravity review", () => {
  it("defaults to Google for an exported session and leaves billing alone", () => {
    const env = { ANTIGRAVITY_CONVERSATION_ID: RAW };
    const stamp = sessionStamp({ env, process: null });
    expect(stamp).toMatchObject({ session: sessionRefOf("antigravity", RAW), provider: "google", model: null });
    expect(providerIndependence(stamp.provider, ["anthropic", "openai"])).toBe("independent");
    expect(providerIndependence(stamp.provider, ["google"])).toBe("same");
    expect(identityOptions({}, { env })).not.toHaveProperty("provider");
    expect(sessionStamp({ env: {}, clientName: "antigravity", process: null })).toMatchObject({ session: null, provider: null });
  });

  it.each([
    ["claude-opus-5-5", "anthropic"],
    ["anthropic/claude-sonnet-4", "anthropic"],
    ["gpt-5", "openai"],
    ["codex-mini", "openai"],
    ["o1", "openai"],
    ["o3-mini", "openai"],
    ["o4-mini", "openai"],
    ["gemini-4-neon", "google"],
    ["anthropic/opus-5.6", "anthropic"],
    ["us.anthropic.claude-opus-5-5-v1:0", "anthropic"],
    ["anthropic:claude-x", "anthropic"],
    ["MODEL_CLAUDE_4_5_SONNET", "anthropic"],
    ["openai/chatgpt-4o", "openai"],
    ["openai/o5", "openai"],
    ["openai:custom", "openai"],
    ["chatgpt-4o", "openai"],
    ["o5", "openai"],
    ["google/gemini-4-neon", "google"],
    ["google:custom", "google"],
    ["models/gemini-4", "google"],
    ["anthropic/gpt-5", "anthropic"],
    ["  ", "google"],
  ])("stamps %s as %s when the bridge gives no provider", (model, provider) => {
    const env = acpEnv({ harness: "antigravity", model });
    expect(sessionStamp({ env, process: null })).toMatchObject({ provider, model });
  });

  it.each(["opencode", "moonshot/kimi", "deepseek-r1", "custom", "opus-5.6", "codexter", "gptish", "o50"])(
    "leaves the provider unknown for %s", (model) => {
      const env = acpEnv({ harness: "antigravity", model });
      expect(sessionStamp({ env, process: null })).toMatchObject({ provider: null, model });
    },
  );

  it("keeps an explicit provider ahead of both the model and harness", () => {
    const env = acpEnv({ harness: "antigravity", model: "claude-opus-5-5", provider: "custom" });
    expect(sessionStamp({ env, process: null }).provider).toBe("custom");
  });
});

describe("what is stated, against what is detected", () => {
  const env = { CLAUDE_CODE_SESSION_ID: RAW };
  const claude = { harness: "claude_code", sessionRef: sessionRefOf("claude_code", RAW) };

  it("fills in the session, and keeps every stated field", () => {
    expect(identityOptions({}, { env })).toEqual(claude);
    expect(identityOptions({ harness: "claude_code", model: "opus" }, { env })).toEqual({ ...claude, model: "opus" });
    expect(identityOptions({ harness: "codex" }, { env })).toEqual({ harness: "codex" });
    expect(identityOptions({ harness: "claude_code", harnessSession: "another" }, { env })).toEqual({ harness: "claude_code", harnessSession: "another" });
    // A session with no harness is completed only when it is the detected one.
    expect(identityOptions({ harnessSession: RAW }, { env })).toEqual({ ...claude, harnessSession: RAW });
    expect(identityOptions({ harnessSession: "another" }, { env })).toEqual({ harnessSession: "another" });
  });

  it("believes the MCP client's own name over inherited variables, and falls back to it alone", () => {
    expect(identityOptions({}, { env, clientName: "claude-code" })).toEqual(claude);
    expect(identityOptions({}, { env, clientName: "some-host" })).toEqual(claude);
    expect(identityOptions({}, { env, clientName: "codex-mcp-client" })).toEqual({ harness: "codex" });
    expect(identityOptions({}, { env: {}, clientName: "codex-mcp-client" })).toEqual({ harness: "codex" });
  });

  it("puts the ACP bridge before the environment, and never makes an option a checkout refuses", () => {
    const home = tempDir("identity-bridge");
    try {
      const key = "0".repeat(36);
      mkdirSync(join(home, "acp"));
      const link = (identity: object) => writeFileSync(join(home, "acp", key), JSON.stringify(identity));
      const bridged = { ...env, STAPLE_HOME: home, STAPLE_ACP_LINK: key };
      const acp = { harness: "opencode", sessionRef: "0123456789abcdef", model: "m", provider: "google", account: "studio" };
      link(acp);
      expect(identityOptions({}, { env: bridged })).toEqual(acp);
      expect(identityOptions({ account: "other" }, { env: bridged })).toEqual({ harness: "opencode", sessionRef: acp.sessionRef, model: "m", account: "other" });
      expect(identityOptions({ harness: "claude_code" }, { env: bridged })).toEqual({ harness: "claude_code" });
      link({ ...acp, account: undefined });
      expect(() => assertAttemptOptions(identityOptions({}, { env: bridged }))).not.toThrow();
    } finally {
      removeDir(home);
    }
  });

  it.each([
    ["claude_code", "anthropic"],
    ["codex", "openai"],
    ["gemini", "google"],
  ])("keeps the %s default for an unrecognized model on a single-provider harness", (harness, provider) => {
    const env = acpEnv({ harness, model: "custom" });
    expect(sessionStamp({ env, process: null }).provider).toBe(provider);
  });

  it("recognizes Gemini even on a bridge without a default provider", () => {
    const env = acpEnv({ harness: "opencode", model: "gemini-4-neon" });
    expect(sessionStamp({ env, process: null }).provider).toBe("google");
  });

  it("adds nothing to a command run outside an agent", () => {
    expect(attemptOptionsFrom({})).toBeUndefined();
  });
});

describe("the CLI and MCP writes", () => {
  const WS = "identity";
  let home: string;
  let mcp: McpHarness;
  let count = 0;

  async function cli(args: string[], env: Record<string, string> = {}): Promise<Record<string, any>> {
    const result = await spawnAsync(process.execPath, cliNodeArgs([...args, "--ws", WS, "--json"]), {
      cwd: home,
      env: bareEnv({ STAPLE_HOME: home, HOME: home, STAPLE_AGENT: "worker", ...env }),
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout) as Record<string, any>;
  }
  const newRef = async () => String((await cli(["new", `Task ${(count += 1)}`])).identifier);
  const current = async (ref: string) => (await cli(["show", ref])).attempts.current as Record<string, any>;
  const claude = (raw: string) => ({ name: "claude_code", sessionRef: sessionRefOf("claude_code", raw) });

  beforeAll(async () => {
    home = tempDir("session-identity");
    await spawnAsync(process.execPath, cliNodeArgs(["init", "--global", WS]), { cwd: home, env: bareEnv({ STAPLE_HOME: home, HOME: home }), encoding: "utf8" });
    mcp = await startMcpClient({ home, cwd: home, agent: "worker", env: { CLAUDE_CODE_SESSION_ID: "mcp-session" } });
  }, 60_000);
  afterAll(async () => {
    await mcp?.close();
    removeDir(home);
  });

  it("record the session a checkout ran in, and check out all the same when it is ambiguous", async () => {
    const ref = await newRef();
    const claimed = await cli(["checkout", ref], { CLAUDE_CODE_SESSION_ID: RAW });
    expect(claimed.attempt.harness).toMatchObject(claude(RAW));
    expect(JSON.stringify(await cli(["show", ref]))).not.toContain(RAW);

    const nested = await newRef();
    expect((await cli(["checkout", nested], { CLAUDE_CODE_SESSION_ID: RAW, CODEX_THREAD_ID: "x" })).attempt).toMatchObject({ state: "running", harness: null });

    const overMcp = await newRef();
    const answer = toolPayload(await mcp.call("checkout_task", { ref: overMcp, ws: WS })) as Record<string, any>;
    expect(answer.attempt.harness).toMatchObject(claude("mcp-session"));
  }, 60_000);

  it.each([
    ["comment", (ref: string) => ["comment", ref, "progress"]],
    ["checkpoint", (ref: string) => ["checkpoint", ref, "--done", "a", "--next", "b", "--files", "c"]],
  ])("fill a missing session from the holder's CLI %s, once", async (verb, args) => {
    const ref = await newRef();
    await cli(["checkout", ref]);
    await cli(args(ref), { CLAUDE_CODE_SESSION_ID: "not-the-holder", STAPLE_AGENT: "bystander" });
    expect((await current(ref)).harness).toBeNull();
    await cli(args(ref), { CLAUDE_CODE_SESSION_ID: `${verb}-1` });
    expect((await current(ref)).harness).toMatchObject(claude(`${verb}-1`));
    // A later write from another session is kept, and changes nothing about who holds it.
    await cli(args(ref), { CLAUDE_CODE_SESSION_ID: `${verb}-2` });
    expect((await current(ref)).harness).toMatchObject(claude(`${verb}-1`));
  }, 60_000);

  it.each([
    ["add_comment", { body: "progress" }],
    ["checkpoint", { done: "a", next: "b", filesTouched: "c" }],
  ])("fill a missing session from the holder's MCP %s", async (tool, input) => {
    const own = await startMcpClient({ home, cwd: home, agent: "worker", env: { CLAUDE_CODE_SESSION_ID: `${tool}-session` } });
    try {
      const ref = await newRef();
      await cli(["checkout", ref]);
      expect((await own.call(tool, { ref, ws: WS, ...input })).isError).not.toBe(true);
      expect((await current(ref)).harness).toMatchObject(claude(`${tool}-session`));
    } finally {
      await own.close();
    }
  }, 60_000);

  it("leave a session that re-claimed the ticket as it is", async () => {
    const ref = await newRef();
    await cli(["checkout", ref]);
    await cli(["checkout", ref], { CLAUDE_CODE_SESSION_ID: "reclaimed" });
    const added = async () => {
      const { transitions } = await cli(["attempt", (await current(ref)).id]);
      return transitions.items.filter((t: any) => t.kind === "attempt_session_added").map((t: any) => t.detail.sessionRef);
    };
    const reclaimed = [sessionRefOf("claude_code", "reclaimed")];
    expect(await added()).toEqual(reclaimed);
    await cli(["comment", ref, "from another shell"], { CLAUDE_CODE_SESSION_ID: "someone-else" });
    expect(await added()).toEqual(reclaimed);
  }, 60_000);

  it("do not record a replayed MCP comment's session on a later checkout", async () => {
    // A session of its own: one that already works another ticket would be refused anyway.
    const own = await startMcpClient({ home, cwd: home, agent: "worker", env: { CLAUDE_CODE_SESSION_ID: "replaying" } });
    try {
      const ref = await newRef();
      const comment = async (key: string) => toolPayload(await own.call("add_comment", { ref, ws: WS, body: "before", idempotency_key: key })) as Record<string, any>;
      expect((await comment("once")).replayed).toBe(false);
      await cli(["checkout", ref]);
      expect((await comment("once")).replayed).toBe(true);
      expect((await current(ref)).harness).toBeNull();
      expect((await comment("twice")).replayed).toBe(false);
      expect((await current(ref)).harness).toMatchObject(claude("replaying"));
    } finally {
      await own.close();
    }
  }, 60_000);

  it("land while another writer holds the session lock, and record the session once it is free", async () => {
    const ref = await newRef();
    await cli(["checkout", ref]);
    const lock = join(home, "hook-pairings.json.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const env = { CLAUDE_CODE_SESSION_ID: "patient" };
    try {
      expect((await cli(["comment", ref, "still lands"], env)).body).toBe("still lands");
      expect((await cli(["checkpoint", ref, "--done", "a", "--next", "b", "--files", "c"], env)).key).toBe("worklog");
    } finally {
      rmSync(lock);
    }
    expect((await current(ref)).harness).toBeNull();
    await cli(["comment", ref, "again"], env);
    expect((await current(ref)).harness).toMatchObject(claude("patient"));
  }, 60_000);

  it("keep the holder's comment when its session belongs to another worker", async () => {
    const [first, second] = [await newRef(), await newRef()];
    await cli(["checkout", first], { CLAUDE_CODE_SESSION_ID: "shared" });
    await cli(["checkout", second, "--agent", "second"]);
    expect((await cli(["comment", second, "still lands", "--author", "second"], { CLAUDE_CODE_SESSION_ID: "shared" })).body).toBe("still lands");
    expect((await current(second)).harness).toBeNull();
  }, 60_000);
});
