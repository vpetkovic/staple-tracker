/**
 * A milestone is a container: the queue expands it to its open work and never hands it out
 * (design/milestones.md). Checkout refuses one, a plan's horizon included, on every surface, so
 * an agent that names `<PREFIX>-1` in a new workspace (the horizon Now) is told what to take
 * instead of claiming an empty slot of the plan.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";

function workspace(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const store = new WorkspaceStore(db, "tote", "TOT");
  store.plan().upgradeRecords();
  return store;
}

const CONTAINER = /is a (horizon|milestone): it holds work and is never checked out itself/;

describe("checkout and a milestone", () => {
  it("refuses a horizon and a plain milestone, and writes nothing", () => {
    const store = workspace();
    const now = store.plan().view().horizons[0]!;
    const plain = store.createIssue({ title: "October cut", kind: "milestone" });
    const before = JSON.stringify(store.db.prepare("SELECT id, status, checkout_agent FROM issues ORDER BY rowid").all());
    for (const ref of [now.identifier!, plain.identifier]) {
      expect(() => store.checkoutIssue(ref, "agent"), ref).toThrow(CONTAINER);
    }
    expect(JSON.stringify(store.db.prepare("SELECT id, status, checkout_agent FROM issues ORDER BY rowid").all())).toBe(before);
    // Ordinary work under it is taken as before.
    const task = store.createIssue({ title: "Ship the cut" });
    store.milestones().addMember(plain.id, task.id, {}, "vp");
    expect(store.checkoutIssue(task.identifier, "agent").checkoutAgent).toBe("agent");
    store.db.close();
  });

  it("leaves a claim an older build took on a milestone with its holder", () => {
    const store = workspace();
    const plain = store.createIssue({ title: "Held before this rule", kind: "milestone" });
    store.db.prepare("UPDATE issues SET status = 'in_progress', checkout_agent = 'agent', checkout_at = ? WHERE id = ?").run(new Date().toISOString(), plain.id);
    expect(store.checkoutIssue(plain.identifier, "agent").checkoutAgent).toBe("agent");
    expect(() => store.checkoutIssue(plain.identifier, "another")).toThrow(CONTAINER);
    store.db.close();
  });
});

describe("on the CLI and over MCP", () => {
  const WS = "tote";
  let home: string;
  let cwd: string;
  let mcp: McpHarness;
  const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "worker" });

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-checkout-milestone-"));
    cwd = mkdtempSync(join(tmpdir(), "staple-checkout-milestone-cwd-"));
    expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home })).status).toBe(0);
    mcp = await startMcpClient({ home, cwd, agent: "worker" });
  }, 60_000);

  afterAll(async () => {
    await mcp?.close();
    for (const path of [home, cwd]) if (path) rmSync(path, { recursive: true, force: true });
  });

  it("refuses the horizon Now, which holds the workspace's first number, with a validation exit", async () => {
    const refused = await cli("checkout", "TOT-1", "--json");
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(CONTAINER);
    const tool = await mcp.call("checkout_task", { ws: WS, ref: "TOT-1", actor: "worker" });
    expect(tool.isError).toBe(true);
    expect(JSON.stringify(tool.content)).toMatch(CONTAINER);
    const shown = JSON.parse((await cli("show", "TOT-1", "--json")).stdout) as { issue: { status: string; checkoutAgent: string | null } };
    expect(shown.issue).toMatchObject({ status: "backlog", checkoutAgent: null });
  }, 60_000);
});
