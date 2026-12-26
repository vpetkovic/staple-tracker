/// <reference lib="dom" />
/**
 * The undo card (`ui://staple/unscaffold`), served by the packaged `staple mcp` and rendered in the
 * minimal, host-agnostic MCP Apps host (`npm run test:views`; also part of `npm test`).
 *
 * `unscaffold_idea` declares it and writes nothing. In the host the card lists what would go and
 * what stays, calls no tool on its own, and its one button goes through the host to the app-only
 * `unscaffold_from_view`, with the reason as the person left it, recorded under the machine's
 * humanName. A preview that is out of date is refused and can be read again; one that is refused
 * has no button.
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
import { testPackageDir } from "./fixtures/package-payload.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const VP = "Mira Lane";
const PERSON = { person: { via: "cli" } } as const;
const WIDTH = 360;

let home: string;
let store: WorkspaceStore;
let client: Client;
let browser: Browser | undefined;
const previousHome = process.env.STAPLE_HOME;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-undo-card-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: "undo" });
  store = ws.store;
  updateConfig(process.env.STAPLE_HOME, { humanName: VP });
  store.setSetting("labs.retraction", true, VP, { via: "cli" });
  const { STAPLE_DB: _db, STAPLE_WS: _ws, ...inherited } = process.env as Record<string, string>;
  client = new Client({ name: "undo-card-host", version: "0.0.0" }, { capabilities: { extensions: MCP_APPS_EXTENSION } });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(testPackageDir(), "staple.mjs"), "mcp"],
      cwd: home,
      env: { ...inherited, STAPLE_DB: ws.dbPath, STAPLE_AGENT: "card-test", NODE_NO_WARNINGS: "1" },
      stderr: "pipe",
    }),
  );
  if (!browserSkipReason("mcp-views-unscaffold", { requireUiBundle: false })) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await client?.close();
  store?.db.close();
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

function scaffolded(title: string) {
  const plan = store.plan();
  const { id, number } = plan.capture({ title, maturity: "shaped", plan: READY_PLAN }, VP, PERSON);
  plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, "agent", PERSON);
  return { id, number: number!, epic: store.getIssue(id).identifier, tasks: store.listIssues({ parent: id }) };
}

const card = async (ref: string, theme: "light" | "dark" = "light") =>
  await renderView(browser!, client, await loadView(client, "unscaffold_idea", { ref, reason: "wrong breakdown" }), { theme, width: WIDTH });

describe.skipIf(Boolean(browserSkipReason("mcp-views-unscaffold", { requireUiBundle: false })))("the undo card in a host", () => {
  it("shows what would go, reads it again when it changed, and undoes it for the person with the reason as they left it", async () => {
    const { id, number, epic, tasks } = scaffolded("Checkout");
    const view = await card(epic);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      const text = await view.frame.locator("article").innerText();
      expect(text).toContain(`Voids ${tasks.length === 1 ? "1 task" : `${tasks.length} tasks`}`);
      expect(text).toContain(`${tasks[0]!.identifier} ${tasks[0]!.title}`);
      expect(text).toContain(`${epic} “Checkout” is the idea ${number} again`);
      const reason = view.frame.locator("[data-undo-reason]");
      expect(await reason.inputValue()).toBe("wrong breakdown");
      expect(await reason.evaluate((node) => getComputedStyle(node).fontSize)).toBe("16px");
      await reason.fill("");
      expect(await view.frame.locator('[data-action="undo"]').isDisabled()).toBe(true);
      await reason.fill("split the wrong way");

      store.updateIssue(tasks[0]!.id, { status: "todo" }, "agent");
      await view.frame.locator('[data-action="undo"]').click();
      await view.frame.locator("[data-problem]").waitFor();
      expect(await view.frame.locator("[data-problem]").innerText()).toContain("changed since the preview");
      expect(store.getIssue(id).kind).toBe("epic");
      await view.frame.locator('[data-action="again"]').click();
      await view.frame.locator("[data-problem]").waitFor({ state: "detached" });
      expect(await reason.inputValue()).toBe("split the wrong way");

      await view.frame.locator('[data-action="undo"]').click();
      await view.frame.locator('[data-undo="undone"]').waitFor();
      expect(await view.frame.locator('[data-undo="undone"]').innerText()).toMatch(/voided by Mira Lane: split the wrong way/);
      expect((await view.record()).toolCalls).toEqual(["unscaffold_from_view", "unscaffold_idea", "unscaffold_from_view"]);
      expect(store.getIssue(id)).toMatchObject({ kind: "idea", identifier: number });
      expect(store.getIssue(tasks[0]!.id).voided).toMatchObject({ by: VP, reason: "split the wrong way" });
    } finally {
      await view.context.close();
    }
  }, 60_000);

  it("names what stops it and offers no button", async () => {
    const { epic, tasks } = scaffolded("Being worked on");
    store.checkoutIssue(tasks[0]!.id, "bot");
    const view = await card(epic, "dark");
    try {
      expectPainted(await measurePaint(view), "dark", WIDTH);
      expect(await view.frame.locator('[data-undo="refused"]').innerText()).toContain("is checked out by bot");
      expect(await view.frame.locator("button").count()).toBe(0);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
  }, 60_000);

  it("reaches every control by keyboard, and says a name is needed while none is set", async () => {
    const { epic } = scaffolded("By keyboard");
    const view = await card(epic);
    try {
      const sweep = await keyboardSweep(view);
      expect([sweep.missed, sweep.unringed]).toEqual([[], []]);
      expect(sweep.reached.some((control) => control.endsWith(":undo"))).toBe(true);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
    updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
    const nobody = await card(epic);
    try {
      expect(await nobody.frame.locator('[data-action="undo"]').isDisabled()).toBe(true);
      expect(await nobody.frame.locator('[data-undo="proposed"]').innerText()).toContain("staple config set humanName");
    } finally {
      await nobody.context.close();
      updateConfig(process.env.STAPLE_HOME!, { humanName: VP });
    }
  }, 60_000);
});
