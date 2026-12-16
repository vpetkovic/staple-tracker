/// <reference lib="dom" />
/**
 * A person's decisions and everyday updates inside the In this thread card (`ui://staple/thread`),
 * served by the packaged `staple mcp` and rendered in the minimal MCP Apps host.
 *
 * From the list a pending gate's row offers Approve. On a ticket's page the person reads its
 * criteria, description and comments without another call, approves or sends it back with a note,
 * comments, and edits the title or description, then Back shows the row updated in place. Every
 * write goes through the host and is checked in the workspace, not only on screen: a duplicate
 * click, a declined prompt, a lost answer and a stale card each leave exactly one write or none,
 * and the card never says done unless the answer did.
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
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { MCP_APPS_EXTENSION, keyboardSweep, loadView, renderView, type RenderedView } from "./fixtures/mcp-apps-harness.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("mcp-views-thread-actions", { requireUiBundle: false });

const AGENT = "thread-actions-test";
const SLUG = "relay";
const PERSON = "Mira Lane";

let home: string;
let dbPath: string;
let browser: Browser | undefined;
const clients: Client[] = [];

/** One gated epic per case, and plain tickets with a description and comments. */
const refs = { approveRow: "", approveLost: "", sendBack: "", unnamed: "", talk: "", stale: "", dup: "", editGate: "", changedWords: "" };

async function connect(): Promise<Client> {
  const { STAPLE_DB: _db, STAPLE_WS: _ws, STAPLE_UI_URL: _ui, ...inherited } = process.env as Record<string, string>;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(testPackageDir(), "staple.mjs"), "mcp"],
    cwd: home,
    env: { ...inherited, STAPLE_DB: dbPath, STAPLE_AGENT: AGENT, STAPLE_UI_URL: "http://127.0.0.1:4999/", NODE_NO_WARNINGS: "1" },
    stderr: "pipe",
  });
  const client = new Client({ name: "thread-actions-host", version: "0.0.0" }, { capabilities: { extensions: MCP_APPS_EXTENSION } });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function text(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

function withStore<T>(fn: (store: ReturnType<typeof resolveWorkspace>["store"]) => T): T {
  const { store } = resolveWorkspace({ db: dbPath });
  try {
    return fn(store);
  } finally {
    store.db.close();
  }
}

const setHumanName = (name: string) => updateConfig(process.env.STAPLE_HOME!, { humanName: name });

/** Comments on `ref` that start with `prefix`. */
const commentsLike = (ref: string, prefix: string) => withStore((store) => store.listComments(ref).filter((comment) => comment.body.startsWith(prefix)));

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-thread-actions-view-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: SLUG });
  dbPath = ws.dbPath;
  const s = ws.store;
  for (const key of ["approveRow", "approveLost", "sendBack", "unnamed", "dup", "editGate"] as const) {
    const epic = s.createIssue({ title: `Resolve edit conflicts (${key})`, kind: "epic", acceptanceCriteria: ["Different fields merge silently"] });
    s.createIssue({ title: `${key}: merge field edits`, parent: epic.identifier });
    s.gateIssue(epic.identifier, { owner: "mira", comment: "Ready for a look." }, "claude");
    refs[key] = epic.identifier;
  }
  refs.talk = s.createIssue({ title: "Debounce the file watcher", description: "Coalesce bursts.\nWindow 250 ms.", acceptanceCriteria: ["Burst test passes at 500 files"] }).identifier;
  s.addComment(refs.talk, "Profiling shows 250 ms is enough.", "codex", "agent");
  s.addComment(refs.talk, "Burst test passes at 500 files.", "rio", "agent");
  refs.stale = s.createIssue({ title: "Show sync status in the tray", description: "Three states." }).identifier;
  refs.changedWords = s.createIssue({ title: "Pause sync on metered networks" }).identifier;
  ws.store.db.close();
  setHumanName(PERSON);
  if (!reason) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  if (home) rmSync(home, { recursive: true, force: true });
});

describe.skipIf(Boolean(reason))("decisions and everyday updates in the In this thread card", () => {
  const rendered: RenderedView[] = [];
  afterAll(async () => {
    await Promise.all(rendered.map((view) => view.context.close()));
  });

  /** A conversation following `items`, opened as a card. */
  async function open(binding: string, items: string[], options: { width?: number; theme?: "light" | "dark"; serverTools?: boolean } = {}): Promise<RenderedView> {
    const client = await connect();
    const followed = (await client.callTool({ name: "follow_items", arguments: { thread: { binding }, refs: items } })) as CallToolResult;
    expect(followed.isError, text(followed)).toBeFalsy();
    const source = await loadView(client, "show_thread", { thread: { binding } });
    const view = await renderView(browser!, client, source, { theme: options.theme ?? "light", width: options.width ?? 360, serverTools: options.serverTools });
    rendered.push(view);
    await view.frame.waitForSelector('[data-view="thread"]');
    return view;
  }

  const row = (view: RenderedView, ref: string) => view.frame.locator(".thread-row", { has: view.frame.locator(".view-ref", { hasText: new RegExp(`^${ref}$`) }) });
  const calls = async (view: RenderedView, name: string) => (await view.record()).toolCalls.filter((call) => call === name).length;
  const waitCalls = async (view: RenderedView, name: string, count: number) => {
    await expect.poll(() => calls(view, name), { timeout: 10_000 }).toBe(count);
  };
  const note = (view: RenderedView) => view.frame.locator("[data-action-note]").textContent();
  const waitNote = async (view: RenderedView, pattern: RegExp) => {
    await expect.poll(async () => (await view.frame.locator("[data-action-note]").count()) > 0 ? await note(view) : "", { timeout: 10_000 }).toMatch(pattern);
  };

  /** Make the host answer `name` differently: decline it, or run it and lose the answer. */
  async function hostAnswers(view: RenderedView, name: string, mode: "decline" | "lose" | "pass"): Promise<void> {
    await view.page.evaluate(
      ({ name, mode }) => {
        const w = window as unknown as { hostCallTool: (params: { name: string }) => Promise<unknown>; realHostCallTool?: (params: { name: string }) => Promise<unknown> };
        w.realHostCallTool ??= w.hostCallTool;
        const real = w.realHostCallTool;
        w.hostCallTool = async (params) => {
          if (params.name !== name || mode === "pass") return real(params);
          if (mode === "decline") throw new Error("The person declined the call.");
          await real(params);
          throw new Error("The connection dropped before the answer arrived.");
        };
      },
      { name, mode },
    );
  }

  async function openItem(view: RenderedView, ref: string): Promise<void> {
    await row(view, ref).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-item]");
    await view.frame.waitForSelector("[data-item]:not(:has([data-reading]))");
  }

  it("a pending gate's row approves inline once, however often it is clicked, and the row says so", async () => {
    const view = await open("conv-approve-row", [refs.approveRow, refs.talk], { width: 720 });
    const approve = row(view, refs.approveRow).locator('[data-action="approve"]');
    expect(await approve.count()).toBe(1);
    // Only the gated row offers it.
    expect(await row(view, refs.talk).locator('[data-action="approve"]').count()).toBe(0);
    await approve.dblclick();
    await waitNote(view, new RegExp(`Approved ${refs.approveRow}\\. Recorded as ${PERSON}\\. Rows keep their place until you refresh\\.`));
    expect(await calls(view, "approve_gate_from_view")).toBe(1);
    expect(await row(view, refs.approveRow).locator("[data-outcome]").textContent()).toMatch(new RegExp(`^Approved by ${PERSON} · .* · from the thread$`));
    expect(await row(view, refs.approveRow).locator('[data-action="approve"]').count()).toBe(0);
    // Still in its place until a refresh.
    expect(await row(view, refs.approveRow).getAttribute("data-group")).toBe("needs_you");
    withStore((store) => {
      expect(store.gate(refs.approveRow)).toMatchObject({ state: "approved", resolvedBy: PERSON });
      expect(store.gateDecision(refs.approveRow)).toMatchObject({ by: PERSON, via: "thread" });
    });
    expect(commentsLike(refs.approveRow, "Approved by")).toHaveLength(1);
    expect(commentsLike(refs.approveRow, "Approved by")[0]).toMatchObject({ author: PERSON, authorType: "user", body: `Approved by ${PERSON} from the thread card.` });
    // The page shows the decision without another read.
    await openItem(view, refs.approveRow);
    expect(await calls(view, "show_ticket")).toBe(0);
    expect(await view.frame.locator("[data-decided]").textContent()).toContain(`Gate approved by ${PERSON} · from the thread`);
  });

  it("a ticket's page shows criteria, description and comments from one read; a comment posts once and Back shows it", async () => {
    const view = await open("conv-talk", [refs.talk]);
    await openItem(view, refs.talk);
    await waitCalls(view, "show_ticket", 1);
    expect(await view.frame.locator('[data-criteria] li').count()).toBe(1);
    await view.frame.locator("[data-description] > summary").click();
    expect(await view.frame.locator("[data-description] .thread-text").textContent()).toBe("Coalesce bursts.\nWindow 250 ms.");
    await view.frame.locator("[data-comments] > summary").click();
    expect(await view.frame.locator("[data-comments] li").count()).toBe(2);
    expect(await view.frame.locator("[data-comments] li").last().textContent()).toContain("Burst test passes at 500 files.");
    // Unfolding read nothing.
    expect((await view.record()).toolCalls).toEqual(["show_ticket"]);

    await view.frame.locator('[data-action="comment"]').click();
    const field = view.frame.locator('[data-compose="comment"] textarea');
    expect(await view.frame.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA");
    // A narrow card's field text is 16px, so focusing it never zooms.
    expect(await field.evaluate((element) => getComputedStyle(element).fontSize)).toBe("16px");
    await field.fill("Ship it once the burst test is in CI.");
    await view.frame.locator('[data-action="post-comment"]').dblclick();
    await waitNote(view, new RegExp(`Commented on ${refs.talk} as ${PERSON}\\.`));
    expect(await calls(view, "comment_from_view")).toBe(1);
    const posted = commentsLike(refs.talk, "Ship it once");
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ author: PERSON, authorType: "user" });
    // The page redrew from the answer: three comments, the new one last.
    expect(await view.frame.locator("[data-comments]").getAttribute("data-comments")).toBe("3");
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.waitForSelector('[data-view="thread"]:not([data-item])');
    expect(await row(view, refs.talk).locator('[data-outcome="comment"]').textContent()).toMatch(new RegExp(`^Commented as ${PERSON}`));
  });

  it("a comment whose answer was lost is not confirmed, and sending it again posts it once", async () => {
    const view = await open("conv-lost-comment", [refs.talk]);
    await openItem(view, refs.talk);
    await view.frame.locator('[data-action="comment"]').click();
    await view.frame.locator('[data-compose="comment"] textarea').fill("Lost answer, one comment.");
    await hostAnswers(view, "comment_from_view", "lose");
    await view.frame.locator('[data-action="post-comment"]').click();
    await waitNote(view, /Your comment was not confirmed: The connection dropped before the answer arrived\. It is kept; Comment again sends it once, never twice\./);
    expect(await view.frame.locator('[data-compose="comment"] textarea').inputValue()).toBe("Lost answer, one comment.");
    expect(commentsLike(refs.talk, "Lost answer")).toHaveLength(1);
    await hostAnswers(view, "comment_from_view", "pass");
    await view.frame.locator('[data-action="post-comment"]').click();
    await waitNote(view, /had already been posted; it was not posted twice\./);
    expect(commentsLike(refs.talk, "Lost answer")).toHaveLength(1);
  });

  it("a declined send-back keeps the note and writes nothing; sending it then decides once", async () => {
    const view = await open("conv-send-back", [refs.sendBack], { width: 720 });
    await openItem(view, refs.sendBack);
    expect(await view.frame.locator("[data-recorded-as]").textContent()).toBe(`Your click is recorded as ${PERSON}.`);
    await view.frame.locator('[data-action="request-changes"]').click();
    const field = view.frame.locator("[data-needs] textarea");
    await field.fill("Conflict copies need the device name.");
    await hostAnswers(view, "request_changes_from_view", "decline");
    await view.frame.locator('[data-action="send-back"]').click();
    await waitNote(view, /Send back was not confirmed: The person declined the call\. Your note is kept\./);
    expect(await field.inputValue()).toBe("Conflict copies need the device name.");
    expect(withStore((store) => store.gate(refs.sendBack)?.state)).toBe("pending");
    // The retry reads the ticket first (still pending), then decides once.
    await hostAnswers(view, "request_changes_from_view", "pass");
    await view.frame.locator('[data-action="send-back"]').click();
    await waitNote(view, new RegExp(`Sent ${refs.sendBack} back with your note\\. Recorded as ${PERSON}\\.`));
    expect(await calls(view, "request_changes_from_view")).toBe(2);
    expect(withStore((store) => store.gate(refs.sendBack))).toMatchObject({ state: "changes_requested", resolvedBy: PERSON });
    expect(commentsLike(refs.sendBack, "Conflict copies need the device name.")).toHaveLength(1);
    expect(await view.frame.locator("[data-decided]").textContent()).toContain(`Changes requested by ${PERSON} · from the thread`);
    expect(await view.frame.locator('[data-action="approve"]').count()).toBe(0);
  });

  it("an approval whose answer was lost reads the ticket before trying again and never decides twice", async () => {
    const view = await open("conv-approve-lost", [refs.approveLost]);
    await openItem(view, refs.approveLost);
    await hostAnswers(view, "approve_gate_from_view", "lose");
    await view.frame.locator('[data-needs] [data-action="approve"]').click();
    await waitNote(view, /Approve was not confirmed: .* Trying again reads .* first, so it is never decided twice\./);
    // Not confirmed, so the card still offers it; the gate is decided on the server.
    expect(await view.frame.locator('[data-needs] [data-action="approve"]').count()).toBe(1);
    await hostAnswers(view, "approve_gate_from_view", "pass");
    const readsBefore = await calls(view, "show_ticket");
    await view.frame.locator('[data-needs] [data-action="approve"]').click();
    await waitNote(view, new RegExp(`gate is no longer pending: it was approved by ${PERSON}\\. Nothing more was sent\\.`));
    expect(await calls(view, "show_ticket")).toBe(readsBefore + 1);
    expect(await calls(view, "approve_gate_from_view")).toBe(1);
    expect(commentsLike(refs.approveLost, "Approved by")).toHaveLength(1);
    await view.frame.locator('[data-action="back"]').click();
    expect(await row(view, refs.approveLost).locator('[data-action="approve"]').count()).toBe(0);
  });

  it("a stale card's approval is refused, writes nothing and takes the buttons away", async () => {
    const view = await open("conv-dup", [refs.dup], { width: 720 });
    // Somebody approves it elsewhere after the card was read.
    withStore((store) => store.approveGate(refs.dup, {}, "pat"));
    const before = withStore((store) => store.listEvents(0, 100_000).length);
    await row(view, refs.dup).locator('[data-action="approve"]').click();
    await waitNote(view, /gate is no longer pending: it was approved by pat\. Nothing was written\. Refresh to see it as it stands\./);
    expect(await row(view, refs.dup).locator('[data-action="approve"]').count()).toBe(0);
    expect(withStore((store) => store.listEvents(0, 100_000).length)).toBe(before);
    expect(commentsLike(refs.dup, "Approved by")).toHaveLength(0);
  });

  it("edits the title and description once; a stale edit is refused and the typing is kept", async () => {
    const view = await open("conv-edit", [refs.stale], { width: 720 });
    await openItem(view, refs.stale);
    await view.frame.locator('[data-action="edit"]').click();
    expect(await view.frame.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value)).toBe("Show sync status in the tray");
    await view.frame.locator('[data-compose="edit"] input').fill("Show sync status in the tray icon");
    await view.frame.locator('[data-compose="edit"] textarea').fill("Three states: synced, syncing, paused.");
    await view.frame.locator('[data-action="save-edit"]').dblclick();
    await waitNote(view, new RegExp(`Saved the title and description of ${refs.stale} as ${PERSON}\\.`));
    expect(await calls(view, "edit_from_view")).toBe(1);
    expect(await view.frame.locator("[data-item-title]").textContent()).toBe("Show sync status in the tray icon");
    expect(withStore((store) => store.getIssue(refs.stale))).toMatchObject({ title: "Show sync status in the tray icon", description: "Three states: synced, syncing, paused." });

    // Somebody else edits the description behind the card; the person's next edit is refused.
    withStore((store) => store.updateIssue(refs.stale, { description: "Their words." }, "codex"));
    await view.frame.locator('[data-action="edit"]').click();
    await view.frame.locator('[data-compose="edit"] textarea').fill("My words.");
    await view.frame.locator('[data-action="save-edit"]').click();
    await waitNote(view, /description changed since the card read it\. Nothing was written; .* Your edit is kept: refresh this item/);
    expect(await view.frame.locator('[data-compose="edit"] textarea').inputValue()).toBe("My words.");
    expect(withStore((store) => store.getIssue(refs.stale).description)).toBe("Their words.");
    // Escape cancels; Back shows the new title on the row.
    await view.frame.locator('[data-compose="edit"] textarea').press("Escape");
    expect(await view.frame.locator('[data-compose="edit"]').count()).toBe(0);
    expect(await view.frame.evaluate(() => document.activeElement?.getAttribute("data-action"))).toBe("edit");
    await view.frame.locator('[data-action="back"]').click();
    expect(await row(view, refs.stale).locator(".view-row-title").textContent()).toBe("Show sync status in the tray icon");
  });

  it("an approval while an edit is open never moves what the edit started from, so somebody's change is not overwritten", async () => {
    const view = await open("conv-edit-gate", [refs.editGate], { width: 720 });
    await openItem(view, refs.editGate);
    await view.frame.locator('[data-action="edit"]').click();
    await view.frame.locator('[data-compose="edit"] textarea').fill("My words.");
    withStore((store) => store.updateIssue(refs.editGate, { description: "Their words." }, "codex"));
    await view.frame.locator('[data-needs] [data-action="approve"]').click();
    await waitNote(view, new RegExp(`Approved ${refs.editGate}\\.`));
    await view.frame.locator('[data-action="save-edit"]').click();
    await waitNote(view, /description changed since the card read it\. Nothing was written/);
    expect(withStore((store) => store.getIssue(refs.editGate).description)).toBe("Their words.");
    // Refreshing the item is how the person sees theirs; saving then writes the person's words.
    await view.frame.locator('[data-action="refresh"]').click();
    await expect.poll(() => view.frame.locator("[data-description]").count()).toBe(1);
    await view.frame.locator('[data-action="save-edit"]').click();
    await waitNote(view, new RegExp(`Saved the description of ${refs.editGate}`));
    expect(withStore((store) => store.getIssue(refs.editGate).description)).toBe("My words.");
  });

  it("a lost comment then changed words: the retry settles the first, posts nothing twice and keeps the new words", async () => {
    const view = await open("conv-changed-words", [refs.changedWords]);
    await openItem(view, refs.changedWords);
    await view.frame.locator('[data-action="comment"]').click();
    const field = view.frame.locator('[data-compose="comment"] textarea');
    await field.fill("Looks good to me");
    await hostAnswers(view, "comment_from_view", "lose");
    await view.frame.locator('[data-action="post-comment"]').click();
    await waitNote(view, /Your comment was not confirmed/);
    await hostAnswers(view, "comment_from_view", "pass");
    await field.fill("Looks good to me.");
    await view.frame.locator('[data-action="post-comment"]').click();
    await waitNote(view, /had already been posted, so it was not posted twice\. Your changed words were not sent; Comment again to add them\./);
    expect(withStore((store) => store.listComments(refs.changedWords).map((comment) => comment.body))).toEqual(["Looks good to me"]);
    expect(await field.inputValue()).toBe("Looks good to me.");
    // Sending again posts the new words, once.
    await view.frame.locator('[data-action="post-comment"]').click();
    await waitNote(view, new RegExp(`Commented on ${refs.changedWords} as ${PERSON}\\.`));
    expect(withStore((store) => store.listComments(refs.changedWords).map((comment) => comment.body))).toEqual(["Looks good to me", "Looks good to me."]);
  });

  it("without a name on this machine a comment or edit is not offered, and the page says how; Approve names the gate's owner", async () => {
    setHumanName("");
    try {
      const view = await open("conv-unnamed", [refs.unnamed]);
      await openItem(view, refs.unnamed);
      for (const action of ["comment", "edit", "comment-band"]) expect(await view.frame.locator(`[data-action="${action}"]`).count(), action).toBe(0);
      expect(await view.frame.locator("[data-needs-name]").textContent()).toContain('staple config set humanName "Your Name"');
      expect(await view.frame.locator("[data-recorded-as]").textContent()).toBe("Your click is recorded as mira, the gate's owner: no name is set on this machine.");
    } finally {
      setHumanName(PERSON);
    }
  });

  it("a host that lets views call no tools offers no Approve, Comment or Edit", async () => {
    const view = await open("conv-toolless", [refs.unnamed, refs.talk], { serverTools: false });
    await view.frame.waitForSelector("[data-toolless]");
    expect(await view.frame.locator('[data-action="approve"]').count()).toBe(0);
    await row(view, refs.talk).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-item]");
    for (const action of ["comment", "edit", "approve", "request-changes"]) expect(await view.frame.locator(`[data-action="${action}"]`).count(), action).toBe(0);
  });

  it("the keyboard reaches Approve, Request changes, Comment and Edit at 360px and 720px, light and dark", async () => {
    for (const theme of ["light", "dark"] as const) {
      for (const width of [360, 720]) {
        const view = await open(`conv-keys-${theme}-${width}`, [refs.unnamed], { theme, width });
        await openItem(view, refs.unnamed);
        const sweep = await keyboardSweep(view);
        expect(sweep.missed, `${theme} ${width}`).toEqual([]);
        expect(sweep.unringed, `${theme} ${width}`).toEqual([]);
        const reached = sweep.reached.map((id) => id.slice(id.indexOf(":") + 1));
        for (const action of ["approve", "request-changes", "comment-band", "comment", "edit", "back"]) {
          expect(reached, `${theme} ${width} ${action}`).toContain(action);
        }
      }
    }
  });
});
