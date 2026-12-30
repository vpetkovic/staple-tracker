/**
 * What the everyday reads cost, in statements, as the CLI and MCP run them. The numbers are the ones
 * from before flows could be stored, and one more on a ticket's own read for its reviews and checks: no list looks a flow up, and no read of a ticket does
 * until the ticket is on one. A change that means to add a read moves its number here.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { writeFlows } from "../src/core/flow-actions.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { REPO_ROOT, runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";

const WS = "orchard";
let home: string;
let counted: string;
let mcp: McpHarness;
let ticket: string;

const env = () => ({ STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });
const counting = () => ({ ...env(), STAPLE_TEST_STATEMENTS: counted, NODE_OPTIONS: `--import ${join(REPO_ROOT, "test", "fixtures", "count-statements-preload.mjs")}` });
const total = () => Number(readFileSync(counted, "utf8"));

const cost = (...args: string[]): Promise<number> => costIn(WS, ...args);
async function costIn(ws: string, ...args: string[]): Promise<number> {
  const result = await runCliAsync([...args, "--ws", ws, "--json"], counting());
  expect(result.status, result.stderr).toBe(0);
  return total();
}

/** A claim of a ticket of its own, on the CLI and over MCP, in a workspace with no flow. */
async function claimCosts() {
  const ws = "meadow";
  expect((await runCliAsync(["init", "--global", ws], env())).status).toBe(0);
  const { store } = resolveWorkspace({ ws });
  const [one, warm, two] = ["CLI", "Warm", "MCP"].map((title) => store.createIssue({ title, status: "todo", allowDuplicate: true }).identifier) as [string, string, string];
  store.db.close();
  const onCli = await costIn(ws, "checkout", one);
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-x", env: counting() });
  try {
    await mcp.call("checkout_task", { ws, ref: warm });
    const before = total();
    expect((await mcp.call("checkout_task", { ws, ref: two })).isError).toBeFalsy();
    return { checkout: onCli, checkout_task: total() - before };
  } finally {
    await mcp.close();
  }
}

async function costs() {
  const cli = { ls: await cost("ls"), show: await cost("show", ticket), inbox: await cost("inbox"), next: await cost("queue", "next") };
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-x", env: counting() });
  try {
    const call = async (name: string, args: object) => {
      // The first call opens the workspace. What every later one costs is the read.
      for (const _ of [1, 2]) await mcp.call(name, { ws: WS, ...args });
      const before = total();
      expect((await mcp.call(name, { ws: WS, ...args })).isError).toBeFalsy();
      return total() - before;
    };
    return { ...cli, get_task: await call("get_task", { ref: ticket }), list_tasks: await call("list_tasks", {}) };
  } finally {
    await mcp.close();
  }
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flow-cost-"));
  counted = join(home, "statements");
  process.env.STAPLE_HOME = home;
  expect((await runCliAsync(["init", "--global", WS], env())).status).toBe(0);
  const { store } = resolveWorkspace({ ws: WS });
  const epic = store.createIssue({ title: "Epic", kind: "epic" });
  for (const title of ["One", "Two", "Three"]) store.createIssue({ title, parent: epic.id, status: "todo" });
  ticket = store.createIssue({ title: "Export the report", parent: epic.id, status: "todo" }).identifier;
  store.db.close();
}, 60_000);
afterAll(() => rmSync(home, { recursive: true, force: true }));

const BEFORE_FLOWS = { ls: 65, show: 116, inbox: 60, next: 101, get_task: 88, list_tasks: 22 };
/** A ticket's own detail also reads the reviews, checks and findings recorded on it, in one statement. No list does. */
const NOW = { ...BEFORE_FLOWS, show: BEFORE_FLOWS.show + 1, get_task: BEFORE_FLOWS.get_task + 1 };

it("is what it was and a ticket's records, in a workspace with no flow", async () => {
  expect(await costs()).toEqual(NOW);
}, 60_000);

it("is what it was to claim a ticket, on no flow", async () => {
  expect(await claimCosts()).toEqual({ checkout: 169, checkout_task: 187 });
}, 60_000);

it("is what it was and a ticket's records, for a ticket that follows one", async () => {
  const { store } = resolveWorkspace({ ws: WS });
  const person = { actor: "sam", person: { via: "cli" } };
  for (const scope of [ticket, "workspace"]) {
    const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, person);
    writeFlows(store, { action: "publish", flow: flow.id, baseRevision: flow.revision, note: "First", scope }, person);
  }
  store.db.close();
  expect(await costs()).toEqual(NOW);
}, 60_000);

it("reads a ticket's place in its flow with the ticket once it is on one, and never in a list", async () => {
  const { store } = resolveWorkspace({ ws: WS });
  store.checkoutIssue(store.getIssue(ticket).id, "agent-x");
  store.db.close();
  // The first read after a claim also catches up on it.
  await costs();
  const onFlow = await costs();
  const plain = await alsoClaimed();
  const lists = ({ ls, inbox, list_tasks }: typeof onFlow) => ({ ls, inbox, list_tasks });
  expect(lists(onFlow)).toEqual(lists(plain));
  expect({ show: onFlow.show - plain.show, get_task: onFlow.get_task - plain.get_task }).toEqual({ show: 25, get_task: 25 });
}, 90_000);

it("reads the stage of the ticket it hands out as next, and of no other", async () => {
  const next = (scope: string) => cost("queue", "next", "--scope", scope);
  const { store } = resolveWorkspace({ ws: WS });
  const [epic, plain] = ["On a flow", "On none"].map((title) => {
    const { id, identifier } = store.createIssue({ title, kind: "epic" });
    const issue = store.createIssue({ title: `${title}, put back`, parent: id, status: "todo" });
    store.checkoutIssue(issue.id, "agent-x");
    store.releaseIssue(issue.id, "agent-x");
    return identifier;
  }) as [string, string];
  store.db.prepare("UPDATE issues SET flow_id = NULL WHERE title = 'On none, put back'").run();
  store.db.close();
  expect(await next(epic) - await next(plain)).toBe(36);
}, 90_000);

/** The same workspace and the same claim, with the ticket taken off its flow. */
async function alsoClaimed() {
  const { store } = resolveWorkspace({ ws: WS });
  store.db.prepare("UPDATE issues SET flow_id = NULL").run();
  store.db.close();
  return costs();
}
