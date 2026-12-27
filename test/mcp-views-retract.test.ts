/// <reference lib="dom" />
/**
 * The retract card (`ui://staple/retract`), served by the packaged `staple mcp` and rendered in the
 * minimal, host-agnostic MCP Apps host (`npm run test:views`; also part of `npm test`).
 *
 * `retract_actor` declares it and writes nothing. In the host the card lists everything the actor
 * wrote under its inverse, what stays and how far this device could look, calls no tool on its own,
 * and its button goes through the host to the app-only `retract_actor_from_view`, with the reason as
 * the person left it, recorded under the machine's humanName. A preview that is out of date is
 * refused and can be read again; one with something in the way offers to leave that standing.
 *
 * The browser half is skipped, saying why, when this machine has no Chromium for playwright-core
 * (and fails in CI instead).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { MCP_APPS_EXTENSION, expectPainted, keyboardSweep, loadView, measurePaint, renderView } from "./fixtures/mcp-apps-harness.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { testPackageDir } from "./fixtures/package-payload.js";

const VP = "Mira Lane";
const WIDTH = 360;

let home: string;
let store: WorkspaceStore;
let client: Client;
let browser: Browser | undefined;
const previousHome = process.env.STAPLE_HOME;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-retract-card-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: "astray" });
  store = ws.store;
  updateConfig(process.env.STAPLE_HOME, { humanName: VP });
  store.setSetting("labs.retraction", true, VP, { via: "cli" });
  const { STAPLE_DB: _db, STAPLE_WS: _ws, ...inherited } = process.env as Record<string, string>;
  client = new Client({ name: "retract-card-host", version: "0.0.0" }, { capabilities: { extensions: MCP_APPS_EXTENSION } });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(testPackageDir(), "staple.mjs"), "mcp"],
      cwd: home,
      env: { ...inherited, STAPLE_DB: ws.dbPath, STAPLE_AGENT: "card-test", NODE_NO_WARNINGS: "1" },
      stderr: "pipe",
    }),
  );
  if (!browserSkipReason("mcp-views-retract", { requireUiBundle: false })) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await client?.close();
  store?.db.close();
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const SINCE = "2020-01-01T00:00:00.000Z";

/** What one bot of its own left behind: a record with a child, a comment and a document. */
function mess(bot: string) {
  const ours = store.createIssue({ title: "Send receipts by email", createdBy: VP, allowDuplicate: true });
  store.putDocument(ours.id, "notes", "Use the new template.", { author: VP });
  const epic = store.createIssue({ title: "Rewrite everything", kind: "epic", createdBy: bot, allowDuplicate: true });
  const child = store.createIssue({ title: "Rewrite the parser", parent: epic.id, createdBy: bot, allowDuplicate: true });
  store.addComment(ours.id, "The cache is safe to delete.", bot, "agent");
  store.putDocument(ours.id, "notes", "Use the old template.", { author: bot });
  store.setEstimate(ours.id, 60, bot);
  return { ours, epic, child };
}

/** A ticket somebody started, which may be left standing, and a rewritten section of an idea dropped since, which may not. */
function stuckBehind(bot: string) {
  const plan = store.plan();
  const { id, number } = plan.capture({ title: "Search", maturity: "exploring", plan: { goal: "Find things" } }, VP, { person: { via: "cli" } });
  plan.update(id, { plan: { goal: "Lose things" } }, bot, {});
  const junk = store.createIssue({ title: "Started already", createdBy: bot, allowDuplicate: true });
  store.checkoutIssue(junk.id, "carol");
  plan.update(id, { maturity: "dropped" }, VP, { person: { via: "cli" } });
  return { junk, idea: number! };
}

const card = async (bot: string, theme: "light" | "dark" = "light") =>
  await renderView(browser!, client, await loadView(client, "retract_actor", { target_actor: bot, since: SINCE, reason: "it misread the brief" }), { theme, width: WIDTH });

describe.skipIf(Boolean(browserSkipReason("mcp-views-retract", { requireUiBundle: false })))("the retract card in a host", () => {
  it("shows everything it would take, reads it again when it changed, and takes it back for the person with the reason as they left it", async () => {
    const { ours, epic, child } = mess("stray");
    const view = await card("stray");
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      const text = await view.frame.locator("article").innerText();
      for (const said of ["Voids 2 records", `${epic.identifier} Rewrite everything and 1 under it`, "Retracts 1 comment", "“The cache is safe to delete.”", "Takes back 1 document", "notes · back to revision 1 by Mira Lane", "1 other change to put right by hand", "this device's event log"]) {
        expect(text).toContain(said);
      }
      const reason = view.frame.locator("[data-retract-reason]");
      expect(await reason.inputValue()).toBe("it misread the brief");
      expect(await reason.evaluate((node) => getComputedStyle(node).fontSize)).toBe("16px");
      await reason.fill("");
      expect(await view.frame.locator('[data-action="retract"]').isDisabled()).toBe(true);
      await reason.fill("the wrong repository");

      store.updateIssue(child.id, { status: "todo" }, "agent");
      await view.frame.locator('[data-action="retract"]').click();
      await view.frame.locator("[data-problem]").waitFor();
      expect(await view.frame.locator("[data-problem]").innerText()).toContain("changed since the preview");
      expect(store.getIssue(epic.id).voided).toBeFalsy();
      await view.frame.locator('[data-action="again"]').click();
      await view.frame.locator("[data-problem]").waitFor({ state: "detached" });
      expect(await reason.inputValue()).toBe("the wrong repository");

      await view.frame.locator('[data-action="retract"]').click();
      await view.frame.locator('[data-retract="taken"]').waitFor();
      expect(await view.frame.locator('[data-retract="taken"]').innerText()).toContain("Taken back by Mira Lane: the wrong repository");
      expect((await view.record()).toolCalls).toEqual(["retract_actor_from_view", "retract_actor", "retract_actor_from_view"]);
      expect(store.getIssue(epic.id).voided).toMatchObject({ by: VP, reason: "the wrong repository" });
      expect(store.getDocument(ours.id, "notes").body).toBe("Use the new template.");
      expect(store.listComments(ours.id)).toEqual([]);
    } finally {
      await view.context.close();
    }
  }, 60_000);

  it("names what is in the way, with no button to take it back, and reads it again around that", async () => {
    const { ours, epic, child } = mess("busy");
    store.checkoutIssue(child.id, "carol");
    const view = await card("busy", "dark");
    try {
      expectPainted(await measurePaint(view), "dark", WIDTH);
      expect(await view.frame.locator('[data-retract="refused"]').innerText()).toContain("is checked out by carol");
      expect(await view.frame.locator('[data-action="retract"]').count()).toBe(0);
      expect((await view.record()).toolCalls).toEqual([]);
      await view.frame.locator('[data-action="leave"]').click();
      await view.frame.locator('[data-retract="proposed"]').waitFor();
      expect(await view.frame.locator('[data-list="left"]').innerText()).toContain("you left it standing");
      await view.frame.locator('[data-action="retract"]').click();
      await view.frame.locator('[data-retract="taken"]').waitFor();
      expect([epic, child].some((issue) => store.getIssue(issue.id).voided)).toBe(false);
      expect(store.listComments(ours.id)).toEqual([]);
    } finally {
      await view.context.close();
    }
  }, 60_000);

  it("says what others wrote is hidden with it, and that what is on a scaffold's tasks is not given back", async () => {
    const { child } = mess("scaffolder");
    store.addComment(child.id, "I need this one", "mira", "agent");
    const plan = store.plan();
    const { id } = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN }, VP, { person: { via: "cli" } });
    plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, "scaffolder", { person: { via: "cli" } });
    const view = await card("scaffolder");
    try {
      expect(await view.frame.locator('[data-list="hidden"]').innerText()).toContain(`${child.identifier} mira's comment “I need this one”`);
      expect(await view.frame.locator('[data-list="removes"]').innerText()).toMatch(/of theirs on the scaffold's tasks go with them and do not come back/);
      expect(await view.frame.locator('[data-retract="proposed"]').innerText()).toContain("a scaffold is made again instead");
      await view.frame.locator('[data-action="retract"]').click();
      await view.frame.locator('[data-retract="taken"]').waitFor();
      expect(await view.frame.locator('[data-retract="taken"]').innerText()).toContain("a scaffold is made again instead");
      expect(await view.frame.locator('[data-list="removes"]').innerText()).toMatch(/went with them and do not come back/);
    } finally {
      await view.context.close();
    }
  }, 60_000);

  it("offers to leave standing only what that clears, and says what the rest needs", async () => {
    const { junk, idea } = stuckBehind("mixed");
    const view = await card("mixed");
    try {
      const band = view.frame.locator('[data-retract="refused"]');
      expect(await band.innerText()).toMatch(new RegExp(`${idea} Search: its document goal cannot be taken back[\\s\\S]*First: change its document goal by hand`));
      const leave = view.frame.locator('[data-action="leave"]');
      expect(await leave.innerText()).toBe(`Leave ${junk.identifier} standing`);
      await leave.click();
      await leave.waitFor({ state: "detached" });
      // Only what leaving would not clear is left, and there is no button that goes nowhere.
      expect(await band.innerText()).toContain("Search");
      expect(await band.innerText()).not.toContain(junk.identifier);
      expect((await view.record()).toolCalls).toEqual(["retract_actor"]);
    } finally {
      await view.context.close();
    }
  }, 60_000);

  it("says so when there is nothing, reaches every control by keyboard, and asks for a name while none is set", async () => {
    const nothing = await card("nobody");
    try {
      expect(await nothing.frame.locator('[data-retract="nothing"]').innerText()).toContain("wrote nothing in this window");
      expect(await nothing.frame.locator('[data-action="retract"]').count()).toBe(0);
    } finally {
      await nothing.context.close();
    }
    mess("keyed");
    const view = await card("keyed");
    try {
      const sweep = await keyboardSweep(view);
      expect([sweep.missed, sweep.unringed]).toEqual([[], []]);
      expect(sweep.reached.some((control) => control.endsWith(":retract"))).toBe(true);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
    updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
    const unnamed = await card("keyed");
    try {
      expect(await unnamed.frame.locator('[data-action="retract"]').isDisabled()).toBe(true);
      expect(await unnamed.frame.locator('[data-retract="proposed"]').innerText()).toContain("staple config set humanName");
    } finally {
      await unnamed.context.close();
      updateConfig(process.env.STAPLE_HOME!, { humanName: VP });
    }
  }, 60_000);
});
