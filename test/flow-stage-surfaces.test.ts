/**
 * The stage of a ticket on a flow, wherever an agent reads or takes the ticket: the CLI and MCP hand
 * out the same facts, and neither says a word of a flow for a ticket on none.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFlows } from "../src/core/flow-actions.js";
import { stageBlock } from "../src/core/flow-stage-block.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const WS = "orchard";
const KEYS = ["flow", "stage", "flowChanged", "flowMoved", "floorChanged"] as const;
let home: string;
let store: WorkspaceStore;
let mcp: McpHarness;

async function said(...args: string[]): Promise<string> {
  const { status, stdout, stderr } = await runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });
  expect(status, stderr).toBe(0);
  return stdout;
}
const cli = async (...args: string[]): Promise<any> => JSON.parse(await said(...args, "--json"));
const tool = async (name: string, input: object): Promise<any> => toolPayload(await mcp.call(name, { ws: WS, ...input }));
const blockIn = (answer: Record<string, unknown>) => Object.fromEntries(KEYS.flatMap((key) => (key in answer ? [[key, answer[key]]] : [])));

/** Each road to a ticket, on the CLI and over MCP. `scope` holds that ticket alone. */
const ROADS: ReadonlyArray<readonly [string, (ref: string, scope: string) => Promise<any>, (ref: string, scope: string) => Promise<any>]> = [
  ["show and get_task", (ref) => cli("show", ref), (ref) => tool("get_task", { ref })],
  ["queue next and next_task", (_, scope) => cli("queue", "next", "--scope", scope), (_, scope) => tool("next_task", { scope })],
  ["checkout and checkout_task", (ref) => cli("checkout", ref), (ref) => tool("checkout_task", { ref })],
  ["run continue and continue_run", () => cli("run", "continue"), () => tool("continue_run", {})],
];

/** A ticket somebody began and put back, alone in its epic, with a run of the agent's over that. */
function putBack(kind: string): { id: string; ref: string; scope: string } {
  const epic = store.createIssue({ title: "Epic", kind: "epic", allowDuplicate: true });
  const { id, identifier: ref } = store.createIssue({ title: "Export the report", kind, parent: epic.id, status: "todo", labels: ["security"], allowDuplicate: true });
  store.checkoutIssue(id, "agent-x");
  store.releaseIssue(id, "agent-x");
  return { id, ref, scope: epic.identifier };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flow-stage-"));
  process.env.STAPLE_HOME = home;
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" })).status).toBe(0);
  ({ store } = resolveWorkspace({ ws: WS }));
  const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, { actor: "sam", person: { via: "cli" } });
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(buildAndReview), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope: "kind:bug" });
  store.setSetting("flows.floor", { agent: ["branch-set"] }, "sam", { via: "cli" });
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-x" });
}, 60_000);
afterAll(async () => {
  await mcp?.close();
  store?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

it("is the same on the CLI and over MCP, on every road to the ticket, and is what the one function says", async () => {
  const { id, ref, scope } = putBack("bug");
  store.runs().start({ actor: "agent-x", scope });
  for (const [road, onCli, overMcp] of ROADS) {
    const [one, other] = [blockIn(await onCli(ref, scope)), blockIn(await overMcp(ref, scope))];
    expect(Object.keys(one), road).toEqual(["flow", "stage", "floorChanged"]);
    expect(other, road).toEqual(one);
    expect(one, road).toEqual(JSON.parse(JSON.stringify(stageBlock(store, id))));
    expect(one, road).toMatchObject({
      flow: { name: "Build and review", number: 1, source: { kind: "kind", ref: "bug" }, round: 1, cap: 3 },
      stage: { id: "build", instructions: "Work on the branch.", gates: [{ gate: "worklog-current" }, { gate: "branch-set", floor: true }], outcomes: [{ outcome: "done", to: { id: "security" }, paths: [{ when: ["label is security"] }, { when: [] }] }] },
    });
  }
  store.runs().stop(store.runs().liveRunOf("agent-x").id, "agent-x", null);
}, 120_000);

it("is on no road for a ticket that is on no flow, though its workspace has one", async () => {
  const { ref, scope } = putBack("task");
  store.runs().start({ actor: "agent-x", scope });
  for (const [road, onCli, overMcp] of ROADS) {
    for (const read of [onCli, overMcp]) expect(blockIn(await read(ref, scope)), road).toEqual({});
  }
  store.runs().stop(store.runs().liveRunOf("agent-x").id, "agent-x", null);
  for (const text of [await said("show", ref), await said("checkout", ref), await said("next", "--scope", putBack("task").scope)]) expect(text).not.toMatch(/flow/i);
}, 120_000);

describe("in a terminal", () => {
  it("is the stage, what it takes to leave and what to record", async () => {
    const { ref, scope } = putBack("bug");
    const asks = ["do         Work on the branch.", "to leave   ○ Worklog current", "           ○ Branch recorded", `record     staple flow record ${ref} done  goes to Security`, "             Security when label is security", "             Checks otherwise"];
    const all = ["flow       Build and review v1 · task type bug", "stage      Build · round 1 of 3", "note       this workspace also asks for Branch recorded here", ...asks];
    const indented = (by: number, lines: string[]) => lines.map((line) => `${" ".repeat(by)}${line}\n`).join("");
    expect(await said("next", "--scope", scope)).toContain(indented(2, all));
    expect(await said("checkout", ref)).toContain(`its flow (do what the stage asks, then record what came of it):\n${indented(2, all)}`);
    expect(await said("show", ref)).toContain(`flow   Build and review v1 · at Build · round 1 of 3\n${indented(7, ["this workspace also asks for Branch recorded here", ...asks])}`);
  }, 60_000);

  it("is handed out with a run's ticket too", async () => {
    const { ref, scope } = putBack("bug");
    store.runs().start({ actor: "agent-x", scope });
    expect(await said("run", "continue")).toMatch(new RegExp(`^take {5}${ref} [\\s\\S]*\\n {4}stage {6}Build · round 1 of 3\\n[\\s\\S]*staple flow record ${ref} done`));
    store.runs().stop(store.runs().liveRunOf("agent-x").id, "agent-x", null);
  }, 60_000);
});
