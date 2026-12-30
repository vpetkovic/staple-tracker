/** Testing a draft on the CLI, over MCP and over HTTP: one answer from each, and nothing written by any. */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { writeFlows } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import type { FlowTest } from "../src/core/flow-test.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview, label, path, withStage } from "./flow-fixtures.js";

const WS = "orchard";
const SAM = { actor: "sam", person: { via: "cli" } };
let home: string;
let store: WorkspaceStore;
let ui: UiHandle;
let mcp: McpHarness;
let flow: string;
const refs: Record<string, string> = {};

const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });
const http = async (path: string) => (await fetch(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}${path}&ws=${WS}`, { headers: { "x-staple-token": ui.token } })).json() as Promise<any>;
/** Every row of every table, the journal's and the events' among them. */
const rows = (): Record<string, [number, string]> =>
  Object.fromEntries((store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name").all() as Array<{ name: string }>).map(({ name }) => {
    const held = store.db.prepare(`SELECT * FROM "${name}"`).all();
    return [name, [held.length, createHash("sha256").update(JSON.stringify(held)).digest("hex")]];
  }));
const save = (text: Flow, revision: string) => (writeFlows(store, { action: "draft", flow, stored: serializeFlow(text), baseRevision: revision }, SAM) as { flow: { revision: string } }).flow.revision;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flow-test-"));
  process.env.STAPLE_HOME = home;
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" })).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  const made = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string; revision: string } }).flow;
  flow = made.id;
  const { flow: { revision } } = writeFlows(store, { action: "publish", flow, note: "First", baseRevision: save(buildAndReview, made.revision), scope: "workspace" }, SAM) as { flow: { revision: string } };
  for (const [title, labels, plan] of [["Plain", [], true], ["Labelled", ["ui"], true], ["Unplanned", [], false], ["Past it", [], true]] as const) {
    const { id, identifier } = store.createIssue({ title, labels: [...labels] });
    refs[title] = identifier;
    store.checkoutIssue(id, "bot");
    writeCheckpoint(store, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
    if (plan) store.putDocument(id, "plan", "# Plan", { author: "bot" });
    if (title === "Past it") store.updateIssue(id, { status: "done" }, "sam");
    else for (const [outcome, by] of [["done", { actor: "bot" }], ["pass", { actor: "bot" }], ["pass", SAM]] as const) await recordOutcome(store, id, { outcome }, by);
  }
  save(withStage("build", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "plan-present", fields: {} }] }, withStage("checks", { outcomes: [path("pass", "security", { when: [label("ui")] }), path("pass", "approval"), path("fail", "build")] })), revision);
  // Settle the open-time upgrade stamp after direct fixture writes so the first surface open
  // during the test does not update `meta.plan_records_upgraded_stamp`.
  store.plan().upgradeRecords({ onOpen: true });
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-x" });
}, 60_000);
afterAll(async () => {
  await mcp?.close();
  ui?.close();
  store?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const timeless = ({ testedAt, ...rest }: FlowTest) => {
  expect(Date.parse(testedAt)).toBeGreaterThan(0);
  return rest;
};

it("answers the same from each, and changes no row of the workspace from any", async () => {
  const before = rows();
  expect(Object.keys(before)).toEqual(expect.arrayContaining(["sync_outbox", "events", "issues", "flow_stage_entries"]));
  for (const [args, command, query] of [
    [[], {}, ""], [["--since", "2026-01-01"], { since: "2026-01-01" }, "&since=2026-01-01"], [["--tickets", `${refs.Plain},${refs.Labelled}`], { tickets: [refs.Plain, refs.Labelled] }, `&tickets=${refs.Plain},${refs.Labelled}`],
  ] as const) {
    const onCli = await cli("flow", "test", flow, ...args, "--json");
    expect(onCli.status, onCli.stderr).toBe(0);
    const answer = timeless(JSON.parse(onCli.stdout));
    expect(answer.tickets.length).toBe("tickets" in command ? 2 : 4);
    expect(timeless(toolPayload(await mcp.call("flow_read", { ws: WS, action: "test", flow, ...command })) as unknown as FlowTest)).toEqual(answer);
    expect(timeless(await http(`/api/flow/test?flow=${flow}${query}`))).toEqual(answer);
  }
  expect(rows()).toEqual(before);
}, 60_000);

it("prints the groups, the figures and why", async () => {
  const { stdout } = await cli("flow", "test", flow);
  expect(stdout.replace(/· \d{4}-\d\d-\d\d \d\d:\d\d\./, "· then.").replace(/since \d{4}-\d\d-\d\d/, "since then")).toBe(`The draft of Build and review, tested against 4 finished tickets · then. Nothing was written.
Finished on this flow since then, the last 30 days.
1 same path · 1 not testable · 1 refused · 1 different route

Would take a different route (1)
  ${refs.Labelled}  Labelled
    Build -> Checks -> Security (assumed) -> Approval -> Finished
    It carried the label ui, so pass from Checks goes to Security.
    not testable: It never came to Security on its own way, so whether Worklog current and A pass from every reviewer were met there cannot be told.

Would be refused (1)
  ${refs.Unplanned}  Unplanned
    Build
    At Build, round 1: Plan document was missing. ${refs.Unplanned} has no plan document.

Not testable (1)
  ${refs["Past it"]}  Past it
    It was closed past its flow at Build, so no outcome was recorded for it there.

Same path (1)
  ${refs.Plain}  Plain
`);
}, 60_000);

it("says what it read as it is now of a ticket that goes the same way too", async () => {
  const kept = store.db.prepare("SELECT id, detail FROM flow_stage_entries WHERE kind = 'outcome'").all() as Array<{ id: string; detail: string }>;
  store.db.prepare("UPDATE flow_stage_entries SET detail = json_remove(detail, '$.ticket') WHERE kind = 'outcome'").run();
  try {
    const { stdout } = await cli("flow", "test", flow, "--tickets", refs.Plain!);
    expect(stdout).toMatch(new RegExp(`Same path \\(1\\)\n  ${refs.Plain}  Plain\n(    current value only: .*\n)*    current value only: the label asked for at Checks \\(ui\\) is what the ticket has now\n$`));
  } finally {
    for (const { id, detail } of kept) store.db.prepare("UPDATE flow_stage_entries SET detail = ? WHERE id = ?").run(detail, id);
  }
}, 60_000);

it("keeps the last results on this computer, whichever surface asked", async () => {
  const answer = JSON.parse((await cli("flow", "test", flow, "--since", "2025-01-01", "--json")).stdout);
  const { tests } = await http(`/api/flow/tests?flow=${flow}`);
  expect(tests).toHaveLength(1);
  expect(tests[0].test).toEqual(answer);
  expect(tests[0].stored).toContain("plan-present");
  expect(await http("/api/flow/tests?flow=../../config")).toEqual({ tests: [] });
  expect(readdirSync(join(home, "flow-tests"))).toHaveLength(1);
}, 60_000);

it("answers where the result cannot be kept, with a warning and no more", async () => {
  rmSync(join(home, "flow-tests"), { recursive: true });
  writeFileSync(join(home, "flow-tests"), "in the way");
  const { status, stdout, stderr } = await cli("flow", "test", flow);
  expect([status, stdout.split("\n")[2]]).toEqual([0, "1 same path · 1 not testable · 1 refused · 1 different route"]);
  expect(stderr.trim().split("\n")).toEqual([expect.stringMatching(/^staple: could not keep the result of this test \(.*\); publishing will not show it\.$/)]);
}, 60_000);
