/**
 * Planning a person does from the In this thread card, over MCP: `capture_idea_from_view`,
 * `ask_question_from_view` and `answer_question_from_view`.
 *
 * App-only (`_meta.ui.visibility: ["app"]`), they take no actor and record the write under the
 * machine's `humanName`, refused while it is unset (never the server's STAPLE_AGENT). Each is
 * safe to repeat: a capture's draft key answers the idea it made, an open question is not asked
 * twice, and an answer is refused once its question is answered, moved or reworded, writing
 * nothing. An answer is one write: the decision naming the person and the card, and the question
 * resolved. A captured idea is followed in the card's conversation; promoted to an epic, it is
 * still reached by its idea number and still in that conversation.
 *
 * Served by the packaged `staple mcp`, the same server the views' tests drive.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import type { ThreadCard } from "../src/mcp-thread-snapshot.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const AGENT = "plan-view-agent";
const PERSON = "Mira Lane";
const KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

let home: string;
let staple: string;
let dbPath: string;
let client: Client;
let idea = "";
/** A shaped idea, promoted to an epic by a test. */
let shaped = "";
const PERSON_WRITE = { person: { via: "plan_view" } } as const;

function text(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function withStore<T>(fn: (store: ReturnType<typeof resolveWorkspace>["store"]) => T): T {
  const { store } = resolveWorkspace({ db: dbPath });
  try {
    return fn(store);
  } finally {
    store.db.close();
  }
}

const ideaCount = () => withStore((store) => (store.db.prepare("SELECT COUNT(*) AS n FROM issues WHERE kind = 'idea'").get() as { n: number }).n);
const planDocs = (ref: string) =>
  withStore((store) => {
    const detail = store.plan().detail(ref);
    return { questions: detail.questions, decisions: detail.decisions };
  });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-plan-view-"));
  staple = join(home, ".staple");
  process.env.STAPLE_HOME = staple;
  const ws = initWorkspace({ global: true, slug: "relay" });
  dbPath = ws.dbPath;
  const captured = ws.store.plan().capture({ title: "Selective sync per folder" }, "codex");
  ws.store.plan().addQuestion(captured.id, "Keep excluded folders visible in the tree?", "codex");
  ws.store.plan().addQuestion(captured.id, "Sync hidden files?", "codex");
  idea = captured.number!;
  shaped = ws.store.plan().capture({ title: "Offline edits queue", maturity: "shaped", plan: READY_PLAN }, "vp", PERSON_WRITE).number!;
  ws.store.db.close();
  updateConfig(staple, { humanName: "" });

  const { STAPLE_DB: _db, STAPLE_WS: _ws, ...inherited } = process.env as Record<string, string>;
  client = new Client({ name: "plan-view-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(testPackageDir(), "staple.mjs"), "mcp"],
      cwd: home,
      env: { ...inherited, STAPLE_HOME: staple, STAPLE_DB: dbPath, STAPLE_AGENT: AGENT, NODE_NO_WARNINGS: "1" },
      stderr: "pipe",
    }),
  );
}, 60_000);

afterAll(async () => {
  await client?.close().catch(() => {});
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("the card's plan tools in tools/list", () => {
  it("declare visibility [app] and take no actor; the agent's capture_idea and update_idea stay model-visible", async () => {
    const { tools } = await client.listTools();
    for (const name of ["capture_idea_from_view", "ask_question_from_view", "answer_question_from_view"]) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(tool._meta, name).toEqual({ ui: { visibility: ["app"] } });
      expect(Object.keys(tool.inputSchema.properties ?? {}), name).not.toContain("actor");
    }
    for (const name of ["capture_idea", "update_idea"]) {
      expect(tools.find((candidate) => candidate.name === name)!._meta, name).toBeUndefined();
    }
  });
});

describe("planning from the card", () => {
  it("refuses every write while humanName is unset, naming the command, and writes nothing", async () => {
    updateConfig(staple, { humanName: "" });
    const before = { ideas: ideaCount(), docs: planDocs(idea) };
    for (const [name, args] of [
      ["capture_idea_from_view", { title: "Nobody's idea", thread: { binding: "conv-a" }, key: KEY }],
      ["ask_question_from_view", { ref: idea, question: "Who asks?" }],
      ["answer_question_from_view", { ref: idea, position: 1, question: "Keep excluded folders visible in the tree?", answer: "Yes." }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(true);
      expect(text(result), name).toContain('staple config set humanName "Your Name"');
    }
    expect({ ideas: ideaCount(), docs: planDocs(idea) }).toEqual(before);
    // The card says so before anyone clicks: show_thread names nobody.
    const card = (await call("show_thread", { thread: { binding: "conv-a" } })).structuredContent as { thread: ThreadCard };
    expect(card.thread.person).toEqual({ name: null });
  });

  it("captures an idea under the person, follows it in the conversation, and a retry with the same key adds nothing", async () => {
    updateConfig(staple, { humanName: PERSON });
    const before = ideaCount();
    const first = await call("capture_idea_from_view", { title: "Pause sync on metered networks", thread: { binding: "conv-a" }, key: KEY });
    expect(first.isError, text(first)).toBeFalsy();
    const answer = first.structuredContent as { idea: { id: string; number: string }; captured: boolean; by: string; thread: { tracked: boolean; added: boolean; collection: string } };
    expect(answer).toMatchObject({ captured: true, by: PERSON, thread: { tracked: true, added: true } });
    expect(withStore((store) => store.getIssue(answer.idea.id).createdBy)).toBe(PERSON);
    // Its capture event says it came from the card.
    const captured = withStore((store) => store.db.prepare("SELECT actor, payload FROM events WHERE issue_id = ? AND kind = 'idea_captured'").get(answer.idea.id) as { actor: string; payload: string });
    expect(captured.actor).toBe(PERSON);
    expect(JSON.parse(captured.payload)).toMatchObject({ via: "thread_card" });
    const again = await call("capture_idea_from_view", { title: "Pause sync on metered networks", thread: { binding: "conv-a" }, key: KEY });
    expect(again.structuredContent).toMatchObject({ captured: false, idea: { id: answer.idea.id }, thread: { tracked: true, added: false } });
    expect(ideaCount()).toBe(before + 1);
    // It is in this conversation's card, and in no other conversation's.
    const mine = (await call("show_thread", { thread: { binding: "conv-a" } })).structuredContent as { thread: ThreadCard };
    expect(mine.thread.items.map((item) => item.issue?.identifier)).toContain(answer.idea.number);
    expect(mine.thread.person).toEqual({ name: PERSON });
    const theirs = (await call("show_thread", { thread: { binding: "conv-b" } })).structuredContent as { thread: ThreadCard };
    expect(theirs.thread.items).toEqual([]);
    const badKey = await call("capture_idea_from_view", { title: "Short key", thread: { binding: "conv-a" }, key: "abc" });
    expect(badKey.isError).toBe(true);
    expect(ideaCount()).toBe(before + 1);
  });

  it("asks a question under the person; the same open question again adds nothing", async () => {
    updateConfig(staple, { humanName: PERSON });
    const asked = await call("ask_question_from_view", { ref: idea, question: "Who owns the folder list?" });
    expect(asked.isError, text(asked)).toBeFalsy();
    expect(asked.structuredContent).toMatchObject({ asked: true, by: PERSON });
    const twice = await call("ask_question_from_view", { ref: idea, question: "  who owns the  folder list? " });
    expect(twice.structuredContent).toMatchObject({ asked: false });
    expect(planDocs(idea).questions.filter((q) => q.text === "Who owns the folder list?")).toHaveLength(1);
    const author = withStore((store) => store.db.prepare("SELECT author FROM document_revisions v JOIN documents d ON d.issue_id = v.issue_id AND d.key = v.key AND d.current_revision = v.revision WHERE d.key = 'questions' AND d.issue_id = ?").get(store.getIssue(idea).id) as { author: string });
    expect(author.author).toBe(PERSON);
  });

  it("answers an open question in one write: a decision naming the person and the card, and the question resolved", async () => {
    updateConfig(staple, { humanName: PERSON });
    const answered = await call("answer_question_from_view", { ref: idea, position: 1, question: "Keep excluded folders visible in the tree?", answer: "Yes, greyed out." });
    expect(answered.isError, text(answered)).toBeFalsy();
    expect(answered.structuredContent).toMatchObject({ by: PERSON, answered: { position: 1 } });
    const docs = planDocs(idea);
    expect(docs.questions[0]).toMatchObject({ text: "Keep excluded folders visible in the tree?", resolved: true });
    expect(docs.questions[1]).toMatchObject({ resolved: false });
    expect(docs.decisions.at(-1)).toMatch(/Answered by Mira Lane from the thread card: “Keep excluded folders visible in the tree\?” Yes, greyed out\.$/);
    // A retry of the same answer (its first response lost) says it is recorded and adds nothing;
    // another answer to an answered question, or a stale card, is refused.
    const again = await call("answer_question_from_view", { ref: idea, position: 1, question: "Keep excluded folders visible in the tree?", answer: "Yes, greyed out." });
    expect(again.isError, text(again)).toBeFalsy();
    expect(again.structuredContent).toMatchObject({ answered: { position: 1, already: true } });
    expect(planDocs(idea)).toEqual(docs);
    const other = await call("answer_question_from_view", { ref: idea, position: 1, question: "Keep excluded folders visible in the tree?", answer: "No." });
    expect(other.isError).toBe(true);
    expect(text(other)).toContain("already answered");
    // The question's revision says where the write came from.
    const summary = withStore((store) => (store.db.prepare("SELECT v.change_summary AS s FROM document_revisions v JOIN documents d ON d.issue_id = v.issue_id AND d.key = v.key AND d.current_revision = v.revision WHERE d.key = 'questions' AND d.issue_id = ?").get(store.getIssue(idea).id) as { s: string }).s);
    expect(summary).toBe("question resolved from the thread card");
    const moved = await call("answer_question_from_view", { ref: idea, position: 2, question: "Keep excluded folders visible in the tree?", answer: "No." });
    expect(moved.isError).toBe(true);
    expect(text(moved)).toContain("moved or changed");
    const empty = await call("answer_question_from_view", { ref: idea, position: 2, question: "Sync hidden files?", answer: "   " });
    expect(empty.isError).toBe(true);
    expect(planDocs(idea)).toEqual(docs);
  });

  it("keeps an idea that became an epic reachable by its idea number and in the conversation that followed it", async () => {
    const followed = await call("follow_items", { thread: { binding: "conv-promote" }, refs: [shaped] });
    expect(followed.isError, text(followed)).toBeFalsy();
    const before = (await call("show_thread", { thread: { binding: "conv-promote" } })).structuredContent as { thread: ThreadCard };
    expect(before.thread.items[0]!.issue).toMatchObject({ identifier: shaped, kind: "idea", ideaNumber: shaped });
    const { id, epic } = withStore((store) => {
      const promoted = store.plan().promote(shaped, "vp", PERSON_WRITE);
      return { id: promoted.id, epic: promoted.identifier! };
    });
    expect(epic).not.toBe(shaped);
    const card = (await call("show_thread", { thread: { binding: "conv-promote" } })).structuredContent as { thread: ThreadCard };
    expect(card.thread.items.map((candidate) => candidate.ref.id)).toEqual([id]);
    expect(card.thread.items[0]!.issue).toMatchObject({ identifier: epic, kind: "epic", ideaNumber: shaped });
    // Its idea number still names it: in a one-off list, and to get_idea for its plan.
    const list = (await call("show_thread", { refs: [shaped] })).structuredContent as { thread: ThreadCard };
    expect(list.thread.items.map((candidate) => candidate.ref.id)).toEqual([id]);
    const plan = await call("get_idea", { ref: shaped });
    expect(plan.isError, text(plan)).toBeFalsy();
    expect(text(await call("show_thread", { thread: { binding: "conv-promote" } }))).toContain(`from idea ${shaped}`);
  });
});
