/**
 * A stage's gates on the CLI and over MCP, and the sessions both stamp: the claim that began the
 * build and the review of it, each made under an agent program of its own.
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FLOW_HELP } from "../src/commands/flow.js";
import { RESERVED_OUTCOME_NAMES } from "../src/core/flows/registry.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { sessionIndependence, stageStamp, type WriterStamp } from "../src/core/flow-evidence.js";
import { stageHistory } from "../src/core/flow-records.js";
import type { StageEvaluation } from "../src/core/stage-gates.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { REPO_ROOT, cliEnvelope, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs, mcpNodeArgs } from "./fixtures/test-bundles.js";
import { gated, walkTo } from "./flow-fixtures.js";

const WS = "app";
const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
type Json = Record<string, any>;
let home: string;
let store: WorkspaceStore;
let mcp: McpHarness;

const env = (extra: Record<string, string> = {}) => bareEnv({ STAPLE_HOME: home, HOME: home, STAPLE_AGENT: "bot", ...extra });
const run = (...args: string[]) => spawnAsync(process.execPath, cliNodeArgs([...args, "--ws", WS]), { cwd: home, env: env(), encoding: "utf8" });
async function cli(...args: string[]): Promise<Json> {
  const { status, stdout, stderr } = await run(...args, "--json");
  expect(status, stderr).toBe(0);
  return JSON.parse(stdout) as Json;
}
const check = async (input: Json) => toolPayload(await mcp.call("check_flow_gate", { ws: WS, ...input })) as Json;
const newRef = () => store.createIssue({ title: "Export the report", allowDuplicate: true }).identifier;

beforeAll(async () => {
  home = tempDir("stage-gates");
  await spawnAsync(process.execPath, cliNodeArgs(["init", "--global", WS]), { cwd: home, env: env(), encoding: "utf8" });
  process.env.STAPLE_HOME = home;
  store = resolveWorkspace({ ws: WS }).store;
  mcp = await startMcpClient({ home, cwd: home, agent: "bot" });
}, 60_000);
afterAll(async () => {
  await mcp?.close();
  store?.db.close();
  removeDir(home);
});

it("no word of staple flow can be an outcome's name", () => {
  const words = [...FLOW_HELP.matchAll(/^staple flow ([\w-]+)/gm)].map(([, word]) => word);
  expect(words.length).toBeGreaterThan(18);
  expect(words.filter((word) => !RESERVED_OUTCOME_NAMES.includes(word!))).toEqual([]);
});

it("a ticket on no flow is answered as it always was, by the tool and the command", async () => {
  const ref = newRef();
  await cli("checkout", ref);
  const answer = await check({ ref });
  expect(Object.keys(answer)).toEqual(["passed", "results"]);
  expect(answer).toEqual(await cli("gate", "check", ref));
  const { status, stderr } = await run("flow", "gates", ref, "--json");
  expect(status).toBe(2);
  expect(cliEnvelope({ stderr } as never).message).toMatch(/is on no flow/);
}, 60_000);

describe("a ticket on a flow", () => {
  beforeAll(() => {
    const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
    const made = write("duplicate", { flow: "staple-default" }).flow;
    const { revision } = write("draft", { flow: made.id, stored: serializeFlow(gated()), baseRevision: made.revision }).flow;
    write("publish", { flow: made.id, note: "First", baseRevision: revision, scope: "workspace" });
  });

  it("answers the same on both, and in words", async () => {
    const ref = newRef();
    await cli("checkout", ref);
    const { stage, ...rest } = await check({ ref });
    expect(stage).toEqual(await cli("flow", "gates", ref));
    expect(stage).toMatchObject({ ref, stage: "build", round: 1, passed: false });
    expect(rest).toEqual(await cli("gate", "check", ref));
    expect(await check({ ref, blocks: ["sources-current"] })).not.toHaveProperty("stage");
    const { stdout } = await run("flow", "gates", ref);
    expect(stdout).toContain(`${ref}  Build · round 1 · not every gate is met\n`);
    expect(stdout).toContain(`  missing       branch-set · ${ref} names no branch. Record it: staple branch ${ref} <name>\n`);
  }, 60_000);

  it("keeps the coordination answers where the flow's version has not synced, and says so of the stage", async () => {
    const ref = newRef();
    await cli("checkout", ref);
    store.db.prepare("UPDATE issues SET flow_version_id = 'fv_elsewhere' WHERE identifier = ?").run(ref);
    const { stage, results } = await check({ ref });
    expect(results).toHaveLength(3);
    expect(stage).toMatchObject({ passed: false, gates: [{ gate: "stage", state: "unverifiable", message: expect.stringMatching(/has not synced to this computer/) }] });
    expect((await run("flow", "gates", ref)).stdout).toContain("  unverifiable  stage · The version of the flow");
  }, 60_000);

  it("shows its holder a floor raised under it", async () => {
    const ref = newRef();
    await cli("checkout", ref);
    store.setSetting("flows.floor", { agent: ["branch-set"], review: ["criteria-marked"] }, "sam", { via: "cli" });
    expect(await cli("show", ref)).not.toHaveProperty("floorChanged");
    walkTo(store, store.getIssue(ref).id, "security", { source: { env: {}, process: null } });
    const floorChanged = { stage: "security", gates: [{ id: "criteria-marked", label: "Acceptance criteria marked" }] };
    expect(await cli("show", ref)).toMatchObject({ floorChanged });
    expect(toolPayload(await mcp.call("get_task", { ws: WS, ref }))).toMatchObject({ floorChanged });
    expect((await run("show", ref)).stdout).toContain("this workspace also asks for Acceptance criteria marked here");
    expect((await run("flow", "gates", ref)).stdout).toContain("  met           criteria-marked (workspace) · ");
    store.resetSetting("flows.floor", "sam", { via: "cli" });
  }, 60_000);

  /** No ancestry is read on Windows (`harness-process.ts`). */
  describe.skipIf(process.platform === "win32")("whose review is independent", () => {
    type Step = { args: string[]; env: NodeJS.ProcessEnv; call?: { name: string; arguments: Json } };
    const shell = (session: string, ...args: string[]): Step => ({ args: cliNodeArgs([...args, "--ws", WS, "--json"]), env: env({ CLAUDE_CODE_SESSION_ID: session }) });
    const tool = (session: string | null, name: string, input: Json): Step => ({ args: mcpNodeArgs(), env: env(session ? { CLAUDE_CODE_SESSION_ID: session } : {}), call: { name, arguments: { ws: WS, ...input } } });
    /** Run the steps one after another under one agent program, and one that is new. */
    async function agent(steps: Step[], { name = "claude", meanwhile }: { name?: string; meanwhile?: () => Promise<void> } = {}): Promise<void> {
      const program = () => spawnAsync(process.execPath, [join(REPO_ROOT, "test/fixtures/fake-harness.mjs"), JSON.stringify(steps)], { cwd: home, env: env(), encoding: "utf8", argv0: name });
      const [{ stdout, stderr }] = await Promise.all([program(), meanwhile?.()]);
      expect(stdout, stderr).not.toBe("");
    }
    /** A step that ends when the test says so, for what happens to the ticket while the program runs on. */
    function pause(): [Step, () => void] {
      const file = join(home, `go-${randomUUID()}`);
      return [{ args: ["-e", `const t = setInterval(() => { if (require("fs").existsSync(${JSON.stringify(file)})) { clearInterval(t); console.log("{}"); } }, 20)`], env: env() }, () => writeFileSync(file, "")];
    }
    const reviewing = (ref: string) => ["flow", "review", ref, "--verdict", "pass", "--reviewer", "security", "--findings", "0"];
    /** To the review, by the session that made the claim: its variables are `built`. */
    function toReview(ref: string, built: Record<string, string>, stamped: Json = { sharedSession: false, provider: "anthropic" }): void {
      const { id } = store.getIssue(ref);
      const at = stageHistory(store.db, id)[0]!;
      expect(at).toMatchObject({ kind: "enter", session: expect.any(String), detail: { process: expect.stringMatching(/^[0-9a-f]{16}$/), ...stamped } });
      walkTo(store, id, "security", { source: { env: built, process: at.detail!.process as string } });
    }
    const independent = async (ref: string) => ((await check({ ref })).stage as StageEvaluation).gates.find(({ gate }) => gate === "independent-review")!;

    it("not one the builder's session wrote, whoever ran it; one from another session", async () => {
      const ref = newRef();
      await agent([shell("one", "checkout", ref)]);
      toReview(ref, { CLAUDE_CODE_SESSION_ID: "one" });
      expect((await independent(ref)).message).toMatch(/has recorded no review/);
      // The claim's own id, given to another program, is still the builder's session.
      await agent([shell("one", ...reviewing(ref))]);
      expect((await independent(ref)).state).toBe("missing");
      await agent([shell("two", ...reviewing(ref))]);
      expect(await independent(ref)).toMatchObject({ state: "met" });
    }, 60_000);

    /** Every line the ticket's history has, each with the whole stamp of whoever held the ticket. */
    function stamped(ref: string): Array<ReturnType<typeof stageHistory>[number]> {
      const lines = stageHistory(store.db, store.getIssue(ref).id);
      for (const line of lines) {
        expect(line, line.kind).toMatchObject({ session: expect.any(String), detail: { process: expect.stringMatching(/^[0-9a-f]{16}$/), sharedSession: false, provider: "anthropic" } });
      }
      return lines;
    }
    /** A reviewer of its own, apart from every one of `lines` and from all of them. */
    async function reviewedApart(ref: string, lines: ReturnType<typeof stamped>): Promise<void> {
      await agent([shell("reviewer", ...reviewing(ref))]);
      const { reviews } = (await cli("show", ref)).flowRecords as { reviews: WriterStamp[] };
      for (const line of lines) expect(sessionIndependence(reviews.at(-1)!, [stageStamp(line)]), line.kind).toBe("independent");
      expect(await independent(ref)).toMatchObject({ state: "met", message: expect.stringMatching(/from another session/) });
      expect(await independent(ref)).not.toHaveProperty("unverified");
    }

    it("another agent's, against every line a checkout, a hand-back, a takeover, a move and an outcome leave", async () => {
      const ref = newRef();
      const { id } = store.getIssue(ref);
      const done = ["--done", "built", "--next", "review", "--files", "a.ts"];
      await agent([shell("one", "checkout", ref), shell("one", "checkpoint", ref, ...done), shell("one", "release", ref)]);
      await agent([shell("two", "checkout", ref)]);
      await agent([{ ...shell("three", "checkout", ref, "--steal-if-stale", "0s"), env: env({ CLAUDE_CODE_SESSION_ID: "three", STAPLE_AGENT: "other" }) }]);
      // A person moves it to a newer version, at the same stage.
      const flow = (await cli("flow", "show", ref)).flow.flowId as string;
      const { revision } = await cli("flow", "show", flow);
      const next = { ...gated(), name: "Build and review again" };
      const draft = writeFlows(store, { action: "draft", flow, stored: serializeFlow(next), baseRevision: revision }, SAM) as { flow: { revision: string } };
      writeFlows(store, { action: "publish", flow, note: "Next", baseRevision: draft.flow.revision, moves: [{ ref, stateVersion: 1 }] }, SAM);
      const program = stageHistory(store.db, id).at(-1)!.detail!.process as string;
      walkTo(store, id, "security", { source: { env: { CLAUDE_CODE_SESSION_ID: "three" }, process: program }, actor: "other" });
      const lines = stamped(ref);
      expect(lines.map(({ kind }) => kind)).toEqual(["enter", "release", "claim", "release", "claim", "move", "outcome"]);
      expect(new Set(lines.map(({ session }) => session)).size).toBe(3);
      await reviewedApart(ref, lines);
    }, 60_000);

    it.each([
      ["the command", () => [shell("runner", "run", "continue")]],
      ["the tool", () => [tool("runner", "continue_run", {})]],
    ])("another agent's, against a ticket a run handed the builder: %s", async (_, take) => {
      const epic = store.createIssue({ title: "Wave", kind: "epic", allowDuplicate: true });
      const { identifier: ref } = store.createIssue({ title: "In a run", parent: epic.id, status: "todo", allowDuplicate: true });
      const { id: run } = store.runs().start({ scope: epic.identifier, actor: "bot" });
      await agent(take());
      toReview(ref, { CLAUDE_CODE_SESSION_ID: "runner" });
      await reviewedApart(ref, stamped(ref));
      store.runs().stop(run, "sam");
    }, 60_000);

    it("not one from the builder's shell after /clear gave it another id than its MCP server has", async () => {
      const ref = newRef();
      const [wait, go] = pause();
      await agent([tool("at-startup", "checkout_task", { ref }), wait, shell("after-clear", ...reviewing(ref))], {
        meanwhile: async () => {
          await vi.waitFor(() => toReview(ref, { CLAUDE_CODE_SESSION_ID: "at-startup" }), { timeout: 20_000, interval: 50 });
          go();
        },
      });
      const { state, facts } = await independent(ref);
      const { builders, reviewers: [asked] } = facts as { builders: Json[]; reviewers: Array<{ reviews: Json[] }> };
      expect(asked!.reviews).toMatchObject([{ process: builders[0]!.process }]);
      expect(builders.map(({ session }) => session)).not.toContain(asked!.reviews[0]!.session);
      expect(state).toBe("missing");
    }, 60_000);

    it("another Codex thread's under one program, and not one its builder started", async () => {
      const ref = newRef();
      const codex = (thread: string, session: string, ...args: string[]): Step => ({ ...shell("", ...args), env: env({ CODEX_THREAD_ID: thread, CODEX_SESSION_ID: session }) });
      const [first, go] = pause();
      const [second, goOn] = pause();
      await agent([codex("root", "root", "checkout", ref), first, codex("child", "root", ...reviewing(ref)), second, codex("other", "other", ...reviewing(ref))], {
        name: "codex",
        meanwhile: async () => {
          await vi.waitFor(() => toReview(ref, { CODEX_THREAD_ID: "root", CODEX_SESSION_ID: "root" }, { sharedSession: true, provider: "openai" }), { timeout: 20_000, interval: 50 });
          go();
          await vi.waitFor(async () => expect((await independent(ref)).message).toMatch(/the session that did the work/), { timeout: 20_000, interval: 50 });
          goOn();
        },
      });
      expect((await independent(ref)).state).toBe("met");
    }, 60_000);

    it("a session nobody reported follows the setting, on both", async () => {
      const ref = newRef();
      await agent([shell("one", "checkout", ref)]);
      toReview(ref, { CLAUDE_CODE_SESSION_ID: "one" });
      await cli(...reviewing(ref));
      expect(await independent(ref)).toMatchObject({ state: "unverifiable" });
      const refused = await mcp.call("set_setting", { ws: WS, key: "flows.unverifiedSessions", value: "allow" });
      expect(JSON.stringify(refused.content)).toMatch(/Only a person can change flows.unverifiedSessions/);
      store.setSetting("flows.unverifiedSessions", "allow", "sam", { via: "cli" });
      expect(await independent(ref)).toMatchObject({ state: "met", unverified: true });
      store.resetSetting("flows.unverifiedSessions", "sam", { via: "cli" });
    }, 60_000);
  });
});
