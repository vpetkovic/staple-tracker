/**
 * A person's everyday writes from the In this thread card, over MCP: a gate decision that names the
 * state the card showed (`expected_gate_state`), `comment_from_view` and `edit_from_view`.
 *
 * Each is app-only and recorded under the machine's humanName (a comment or edit is refused while it
 * is unset), never STAPLE_AGENT, with `via: thread`. Each is safe against a duplicate click, a stale
 * card and a retry after a lost answer: the second call writes nothing and never reads as a fresh
 * success. The ticket card these answer with carries the description, the newest comments and the
 * person a click is recorded as.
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
import { testPackageDir } from "./fixtures/package-payload.js";

const AGENT = "thread-agent";

let home: string;
let staple: string;
let dbPath: string;
let client: Client;
const refs = { approve: "", sendBack: "", stale: "", regated: "", plain: "", edit: "", long: "" };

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

const setHumanName = (name: string) => updateConfig(staple, { humanName: name });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-thread-actions-"));
  staple = join(home, ".staple");
  process.env.STAPLE_HOME = staple;
  const ws = initWorkspace({ global: true, slug: "relay" });
  dbPath = ws.dbPath;
  for (const key of ["approve", "sendBack", "stale", "regated"] as const) {
    const epic = ws.store.createIssue({ title: `Gate ${key}`, kind: "epic" });
    ws.store.createIssue({ title: `${key}: first step`, parent: epic.identifier, status: "todo" });
    ws.store.gateIssue(epic.identifier, { owner: "reviewer" }, "pat");
    refs[key] = epic.identifier;
  }
  refs.plain = ws.store.createIssue({ title: "Retry uploads with backoff", description: "Back off 1s, 2s, 4s." }).identifier;
  refs.edit = ws.store.createIssue({ title: "Hash large files", description: "In chunks." }).identifier;
  refs.long = ws.store.createIssue({ title: "Lots of talk" }).identifier;
  for (let n = 1; n <= 7; n += 1) ws.store.addComment(refs.long, n === 7 ? "x".repeat(2500) : `note ${n}`, "codex", "agent");
  ws.store.db.close();

  const { STAPLE_DB: _db, STAPLE_WS: _ws, ...inherited } = process.env as Record<string, string>;
  client = new Client({ name: "thread-actions-test", version: "0.0.0" });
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

describe("the thread card's tools in tools/list", () => {
  it("are app-only, take no actor, and take the thread view", async () => {
    const { tools } = await client.listTools();
    for (const name of ["comment_from_view", "edit_from_view", "approve_gate_from_view", "request_changes_from_view"]) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(tool, name).toBeDefined();
      expect(tool._meta, name).toEqual({ ui: { visibility: ["app"] } });
      expect(Object.keys(tool.inputSchema.properties ?? {}), name).not.toContain("actor");
      expect(tool.inputSchema.properties?.view, name).toMatchObject({ enum: ["ticket_card", "queue", "thread"] });
    }
    expect(tools.find((tool) => tool.name === "comment_from_view")!.inputSchema.required).toEqual(expect.arrayContaining(["ref", "body", "idempotency_key", "view"]));
  });
});

describe("a gate decision from the thread card", () => {
  it("approves once: a duplicate click or a retry after a lost answer is refused and writes nothing", async () => {
    setHumanName("Mira Lane");
    const first = await call("approve_gate_from_view", { ref: refs.approve, view: "thread", expected_gate_state: "pending" });
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({
      decision: { by: "Mira Lane", via: "thread" },
      ticket: { identifier: refs.approve, decision: { state: "approved", by: "Mira Lane", via: "thread" }, person: "Mira Lane" },
    });
    const before = withStore((store) => ({ comments: store.commentCount(refs.approve), events: store.listEvents(0, 10_000).length }));
    const again = await call("approve_gate_from_view", { ref: refs.approve, view: "thread", expected_gate_state: "pending" });
    expect(again.isError).toBe(true);
    expect(text(again)).toMatch(/^ERROR\(conflict\): .*'s gate is no longer pending: it was approved by Mira Lane\. Nothing was written\./);
    withStore((store) => {
      expect(store.commentCount(refs.approve)).toBe(before.comments);
      expect(store.listEvents(0, 10_000).length).toBe(before.events);
      expect(store.listComments(refs.approve).at(-1)).toMatchObject({ author: "Mira Lane", authorType: "user", body: "Approved by Mira Lane from the thread card." });
    });
  });

  it("sends back once with the note: a second send is refused, so the note is never posted twice", async () => {
    setHumanName("Mira Lane");
    const first = await call("request_changes_from_view", { ref: refs.sendBack, view: "thread", comment: "Name the expiry rule.", expected_gate_state: "pending" });
    expect(first.structuredContent).toMatchObject({ gate: { state: "changes_requested" }, decision: { via: "thread" } });
    const again = await call("request_changes_from_view", { ref: refs.sendBack, view: "thread", comment: "Name the expiry rule.", expected_gate_state: "pending" });
    expect(again.isError).toBe(true);
    expect(text(again)).toMatch(/no longer pending: it was sent back by Mira Lane\. Nothing was written\./);
    withStore((store) => {
      expect(store.listComments(refs.sendBack).filter((comment) => comment.body.startsWith("Name the expiry rule."))).toHaveLength(1);
    });
  });

  it("without expected_gate_state keeps today's behaviour (approve still ends a sent-back gate)", async () => {
    setHumanName("Mira Lane");
    await call("request_changes_from_view", { ref: refs.stale, view: "ticket_card", comment: "Again." });
    const approve = await call("approve_gate_from_view", { ref: refs.stale, view: "queue" });
    expect(approve.isError).toBeFalsy();
    expect(approve.structuredContent).toMatchObject({ gate: { state: "approved" } });
  });
});

describe("a gate requested again since the card read it", () => {
  it("is another gate: a decision naming the first one's request time is refused and writes nothing", async () => {
    setHumanName("Mira Lane");
    const seen = withStore((store) => store.gate(refs.regated)!.requestedAt);
    // Sent back elsewhere, then gated again: pending once more, but not the gate the card showed.
    withStore((store) => store.requestChanges(refs.regated, { comment: "Split it." }, "pat"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    withStore((store) => store.gateIssue(refs.regated, { owner: "reviewer" }, "claude"));
    const before = withStore((store) => store.commentCount(refs.regated));
    const stale = await call("approve_gate_from_view", { ref: refs.regated, view: "thread", expected_gate_state: "pending", expected_gate_requested_at: seen });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toMatch(/^ERROR\(conflict\): .*'s gate was requested again by claude since the card read it\. Nothing was written/);
    withStore((store) => {
      expect(store.gate(refs.regated)?.state).toBe("pending");
      expect(store.commentCount(refs.regated)).toBe(before);
    });
    // Naming the gate as it stands now decides it.
    const current = withStore((store) => store.gate(refs.regated)!.requestedAt);
    const fresh = await call("approve_gate_from_view", { ref: refs.regated, view: "thread", expected_gate_state: "pending", expected_gate_requested_at: current });
    expect(fresh.isError).toBeFalsy();
  });
});

describe("comment_from_view", () => {
  it("is refused while humanName is unset, and writes nothing", async () => {
    setHumanName("");
    const result = await call("comment_from_view", { ref: refs.plain, body: "Looks right.", idempotency_key: "thread-key-0001", view: "thread" });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^ERROR\(validation\): A comment or edit from a card is recorded as yours, so it needs your name: run `staple config set humanName/);
    withStore((store) => expect(store.commentCount(refs.plain)).toBe(0));
  });

  it("records the person with via thread; the same key replays instead of posting twice", async () => {
    setHumanName("Mira Lane");
    const args = { ref: refs.plain, body: "  Looks right; ship it.  ", idempotency_key: "thread-key-0002", view: "thread" };
    const first = await call("comment_from_view", args);
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({
      replayed: false,
      by: "Mira Lane",
      via: "thread",
      comment: { author: "Mira Lane", authorType: "user", body: "  Looks right; ship it.  " },
      ticket: { identifier: refs.plain, comments: { total: 1, latest: [{ author: "Mira Lane", body: "  Looks right; ship it.  ", truncated: false }] } },
    });
    const retry = await call("comment_from_view", args);
    expect(retry.structuredContent).toMatchObject({ replayed: true, comment: { id: (first.structuredContent as { comment: { id: string } }).comment.id } });
    withStore((store) => {
      expect(store.commentCount(refs.plain)).toBe(1);
      const id = store.getIssue(refs.plain).id;
      const added = store.listEvents(0, 10_000).filter((event) => event.issueId === id && event.kind === "comment_added");
      expect(added).toHaveLength(1);
      expect(added[0]).toMatchObject({ actor: "Mira Lane", payload: { via: "thread" } });
      expect(store.listEvents(0, 10_000).filter((event) => event.issueId === id).map((event) => event.actor)).not.toContain(AGENT);
    });
  });

  it("refuses an empty comment and a missing key", async () => {
    setHumanName("Mira Lane");
    const empty = await call("comment_from_view", { ref: refs.plain, body: "   ", idempotency_key: "thread-key-0003", view: "thread" });
    expect(empty.isError).toBe(true);
    const keyless = await call("comment_from_view", { ref: refs.plain, body: "No key", view: "thread" });
    expect(keyless.isError).toBe(true);
    withStore((store) => expect(store.commentCount(refs.plain)).toBe(1));
  });

  it("keeps the person's words as written, and a replay names who the first comment is under", async () => {
    setHumanName("Mira Lane");
    const args = { ref: refs.edit, body: "    indented code\n\nmore\n", idempotency_key: "thread-key-0004", view: "thread" };
    const first = await call("comment_from_view", args);
    expect(first.structuredContent).toMatchObject({ comment: { body: "    indented code\n\nmore\n" } });
    setHumanName("Pat Doe");
    const replay = await call("comment_from_view", args);
    expect(replay.structuredContent).toMatchObject({ replayed: true, by: "Mira Lane", comment: { author: "Mira Lane" } });
    setHumanName("Mira Lane");
  });
});

describe("edit_from_view", () => {
  it("writes a field still at its base, and a retry that finds it saved writes nothing", async () => {
    setHumanName("Mira Lane");
    const args = { ref: refs.edit, title: "Hash large files in chunks", description: "Chunks of 4 MiB.", base: { title: "Hash large files", description: "In chunks." }, view: "thread" };
    const first = await call("edit_from_view", args);
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({ changed: ["title", "description"], by: "Mira Lane", via: "thread", ticket: { title: "Hash large files in chunks", description: "Chunks of 4 MiB." } });
    const updatedAt = withStore((store) => store.getIssue(refs.edit).updatedAt);
    const retry = await call("edit_from_view", args);
    expect(retry.isError).toBeFalsy();
    expect(retry.structuredContent).toMatchObject({ changed: [] });
    withStore((store) => expect(store.getIssue(refs.edit).updatedAt).toBe(updatedAt));
  });

  it("records the edit under the person, from the thread, and keeps the description as written", async () => {
    setHumanName("Mira Lane");
    const result = await call("edit_from_view", { ref: refs.plain, description: "    step one\n    step two\n", base: { description: "Back off 1s, 2s, 4s." }, view: "thread" });
    expect(result.structuredContent).toMatchObject({ changed: ["description"] });
    withStore((store) => {
      expect(store.getIssue(refs.plain).description).toBe("    step one\n    step two\n");
      const id = store.getIssue(refs.plain).id;
      const edits = store.listEvents(0, 10_000).filter((event) => event.issueId === id && event.kind === "issue_edited");
      expect(edits).toHaveLength(1);
      expect(edits[0]).toMatchObject({ actor: "Mira Lane", payload: { fields: ["description"], via: "thread" } });
    });
    // An agent's update_task still emits no such event.
    await call("update_task", { ref: refs.plain, description: "Back off 1s, 2s, 4s.", actor: "codex" });
    withStore((store) => {
      const id = store.getIssue(refs.plain).id;
      expect(store.listEvents(0, 10_000).filter((event) => event.issueId === id && event.kind === "issue_edited")).toHaveLength(1);
    });
  });

  it("refuses a field somebody changed since the card read it, and writes nothing", async () => {
    setHumanName("Mira Lane");
    withStore((store) => store.updateIssue(refs.edit, { description: "Somebody else's words." }, "codex"));
    const result = await call("edit_from_view", { ref: refs.edit, title: "Hash files", description: "Mine.", base: { title: "Hash large files in chunks", description: "Chunks of 4 MiB." }, view: "thread" });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^ERROR\(conflict\): .*'s description changed since the card read it\. Nothing was written/);
    withStore((store) => expect(store.getIssue(refs.edit)).toMatchObject({ title: "Hash large files in chunks", description: "Somebody else's words." }));
  });

  it("refuses an empty title, nothing to edit, and an unset humanName", async () => {
    setHumanName("Mira Lane");
    expect((await call("edit_from_view", { ref: refs.edit, title: "  ", base: { title: "Hash large files in chunks" }, view: "thread" })).isError).toBe(true);
    expect((await call("edit_from_view", { ref: refs.edit, base: {}, view: "thread" })).isError).toBe(true);
    setHumanName("");
    const unnamed = await call("edit_from_view", { ref: refs.edit, title: "Renamed", base: { title: "Hash large files in chunks" }, view: "thread" });
    expect(unnamed.isError).toBe(true);
    withStore((store) => expect(store.getIssue(refs.edit).title).toBe("Hash large files in chunks"));
  });
});

describe("the ticket card's comments, description and person", () => {
  it("carries the count, the newest five oldest first with long bodies cut, and the text says the latest", async () => {
    setHumanName("Mira Lane");
    const result = await call("show_ticket", { ref: refs.long });
    const ticket = (result.structuredContent as { ticket: { comments: { total: number; latest: Array<{ body: string; truncated: boolean }> }; person: string | null; description: string | null } }).ticket;
    expect(ticket.comments.total).toBe(7);
    expect(ticket.comments.latest.map((comment) => comment.body.slice(0, 6))).toEqual(["note 3", "note 4", "note 5", "note 6", "xxxxxx"]);
    expect(ticket.comments.latest.at(-1)).toMatchObject({ truncated: true });
    expect(ticket.comments.latest.at(-1)!.body).toHaveLength(2000);
    expect(ticket.person).toBe("Mira Lane");
    expect(ticket.description).toBeNull();
    const lines = text(result).split("\n");
    const head = lines.indexOf("7 comments, the newest 5:");
    expect(head).toBeGreaterThan(0);
    expect(lines.slice(head + 1, head + 6).map((line) => line.replace(/ at [^:]+:\d\d:/, ":"))).toEqual([
      "  codex: “note 3”",
      "  codex: “note 4”",
      "  codex: “note 5”",
      "  codex: “note 6”",
      `  codex: “${"x".repeat(299)}…” (cut; list_comments has it all)`,
    ]);
    const plain = await call("show_ticket", { ref: refs.plain });
    expect(text(plain)).toContain("Description:\n  Back off 1s, 2s, 4s.");
  });
});
