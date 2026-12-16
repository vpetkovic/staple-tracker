/**
 * Following created and claimed work in a conversation, and adding or removing items, through a
 * real MCP server over stdio (`src/mcp-threads.ts`). Workspaces live in a scratch staple home;
 * the selections in that home's hub.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startMcpClient, toolPayload, type McpHarness, type ToolCallResult } from "./fixtures/contract-support.js";

const AGENT = "agent-one";
let home: string;
let root: string;
let cwd: string;
let mcp: McpHarness;
let otherHost: McpHarness;
let store: WorkspaceStore;
let otherStore: WorkspaceStore;
const previousHome = process.env.STAPLE_HOME;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-follow-home-"));
  root = mkdtempSync(join(tmpdir(), "staple-follow-root-"));
  cwd = mkdtempSync(join(tmpdir(), "staple-follow-cwd-"));
  process.env.STAPLE_HOME = home;
  for (const slug of ["app", "web"]) mkdirSync(join(root, slug), { recursive: true });
  store = initWorkspace({ dir: join(root, "app"), slug: "app" }).store;
  otherStore = initWorkspace({ dir: join(root, "web"), slug: "web" }).store;
  mcp = await startMcpClient({ home, cwd, agent: AGENT, env: { STAPLE_HOST_ID: "host-one" } });
  otherHost = await startMcpClient({ home, cwd, agent: AGENT, env: { STAPLE_HOST_ID: "host-two" } });
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  await otherHost?.close();
  store?.db.close();
  otherStore?.db.close();
  for (const dir of [home, root, cwd]) rmSync(dir, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

type Payload = Record<string, any>;

async function call(name: string, args: Record<string, unknown>, via: McpHarness = mcp): Promise<ToolCallResult> {
  return via.call(name, { ws: "app", ...args });
}
async function okCall(name: string, args: Record<string, unknown>, via: McpHarness = mcp): Promise<Payload> {
  const result = await call(name, args, via);
  expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
  // The text fallback carries the same facts as the structured result.
  expect(toolPayload(result)).toEqual(result.structuredContent);
  return result.structuredContent as Payload;
}
async function listed(thread: Record<string, string>, ws = "app"): Promise<Payload> {
  return okCall("list_thread", { thread, ws, limit: 200 });
}
const identifiers = (list: Payload): Array<string | null> => list.items.map((item: Payload) => item.identifier ?? item.key);

/** Every row of every selection on this machine. */
function hubItems(): number {
  const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
  try {
    return Number((db.prepare("SELECT COUNT(*) AS n FROM thread_items").get() as { n: number }).n);
  } finally {
    db.close();
  }
}
function hubCollections(): number {
  const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
  try {
    return Number((db.prepare("SELECT COUNT(*) AS n FROM thread_collections").get() as { n: number }).n);
  } finally {
    db.close();
  }
}

/** What following must never change in the workspace: issues, gates, queue order and the synced journal. */
function workspaceFacts(): unknown {
  const all = (sql: string) => store.db.prepare(sql).all();
  return {
    issues: all("SELECT id, identifier, status, checkout_agent, gate_state, updated_at FROM issues ORDER BY id"),
    queue: all("SELECT * FROM queue_entries ORDER BY rank"),
    events: all("SELECT COUNT(*) AS n FROM events"),
    outbox: all("SELECT COUNT(*) AS n FROM sync_outbox"),
  };
}

describe("a create or claim in a bound conversation", () => {
  it("adds exactly one item for each successful create and fresh claim", async () => {
    const created = await okCall("create_task", { title: "Created in A", thread: { binding: "conversation-a" } });
    expect(created.thread).toEqual({ collection: expect.stringMatching(/^thr_/), bound: true, added: true, tracked: true });
    const key = created.thread.collection;

    const other = await okCall("create_task", { title: "Claimed in A" });
    expect(other.thread).toBeUndefined();
    const claimed = await okCall("checkout_task", { ref: other.identifier, thread: { binding: "conversation-a" } });
    expect(claimed.status).toBe("in_progress");
    expect(claimed.thread).toEqual({ collection: key, bound: true, added: true, tracked: true });

    const list = await listed({ binding: "conversation-a" });
    expect(list).toMatchObject({ collection: key, bound: true, saved: true, total: 2, next: null, missing: [] });
    expect(list.items.map((item: Payload) => [item.identifier, item.source, item.available, item.title])).toEqual([
      [created.identifier, "created", true, "Created in A"],
      [other.identifier, "claimed", true, "Claimed in A"],
    ]);
    // The same selection by its key, for a host with no conversation identifier.
    expect(identifiers(await listed({ collection: key }))).toEqual(identifiers(list));
  });

  it("adds nothing for a replayed create, a retried claim, a preview or a refusal", async () => {
    const first = await okCall("create_task", { title: "Idempotent", idempotency_key: "idem-1", thread: { binding: "conversation-r" } });
    expect(first.thread.added).toBe(true);
    const replay = await okCall("create_task", { title: "Idempotent", idempotency_key: "idem-1", thread: { binding: "conversation-r" } });
    expect(replay.replayed).toBe(true);
    expect(replay.thread).toMatchObject({ added: false, tracked: true, reason: "replayed" });

    await okCall("checkout_task", { ref: first.identifier, thread: { binding: "conversation-r" } });
    const again = await okCall("checkout_task", { ref: first.identifier, thread: { binding: "conversation-r" } });
    expect(again.thread).toEqual({ collection: first.thread.collection, bound: true, added: false, tracked: true });

    const before = hubItems();
    const duplicate = await call("create_task", { title: "Idempotent", thread: { binding: "conversation-r" } });
    expect(duplicate.isError).toBe(true);
    const held = await call("checkout_task", { ref: first.identifier, actor: "agent-two", thread: { binding: "conversation-r" } });
    expect(held.isError).toBe(true);
    const preview = await okCall("create_milestone", { title: "Preview only", preview: true, thread: { binding: "conversation-r" } });
    expect(preview.preview).toBe(true);
    expect(preview.thread).toBeUndefined();
    expect(hubItems()).toBe(before);
    expect(identifiers(await listed({ binding: "conversation-r" }))).toEqual([first.identifier]);
  });

  it("follows a claim another conversation resumes, though the same agent already holds it", async () => {
    const ticket = await okCall("create_task", { title: "Resumed elsewhere" });
    await okCall("checkout_task", { ref: ticket.identifier, thread: { binding: "conversation-crashed" } });
    const resumed = await okCall("checkout_task", { ref: ticket.identifier, thread: { binding: "conversation-resumed" } });
    expect(resumed.thread).toMatchObject({ added: true, tracked: true });
    expect(identifiers(await listed({ binding: "conversation-resumed" }))).toEqual([ticket.identifier]);
    expect(identifiers(await listed({ binding: "conversation-crashed" }))).toEqual([ticket.identifier]);
  });

  it("follows an imported idea", async () => {
    const imported = await okCall("import_idea", { content: "# Imported plan\n\nA brief.\n", filename: "plan.md", thread: { binding: "conversation-p2" } });
    expect(imported.thread).toMatchObject({ added: true, tracked: true });
    const list = await listed({ binding: "conversation-p2" });
    expect(list.items.map((item: Payload) => [item.issueKind, item.ideaNumber, item.title])).toEqual([["idea", imported.idea.idea.number, "Imported plan"]]);
  });

  it("adds nothing for a read, a mention or a call that carries no thread", async () => {
    const before = hubItems();
    const ticket = await okCall("create_task", { title: "Mentioned only" });
    await okCall("get_task", { ref: ticket.identifier });
    expect((await call("show_ticket", { ref: ticket.identifier })).isError).toBeFalsy();
    await okCall("add_comment", { ref: ticket.identifier, body: "see the conversation" });
    await okCall("checkout_task", { ref: ticket.identifier });
    await okCall("list_thread", { refs: [ticket.identifier] });
    expect(hubItems()).toBe(before);
    // A binding nothing was followed under reads as an empty list and is not made by the read.
    const collections = hubCollections();
    expect(await listed({ binding: "never-used" })).toMatchObject({ collection: null, bound: true, saved: false, total: 0, items: [] });
    expect(hubCollections()).toBe(collections);
  });

  it("follows created ideas and milestones", async () => {
    const idea = await okCall("capture_idea", { title: "A new idea", thread: { binding: "conversation-p" } });
    expect(idea.thread).toMatchObject({ added: true, tracked: true });
    const milestone = await okCall("create_milestone", { title: "December", thread: { binding: "conversation-p" } });
    expect(milestone.thread).toMatchObject({ added: true, tracked: true });
    const list = await listed({ binding: "conversation-p" });
    expect(list.items.map((item: Payload) => [item.issueKind, item.ideaNumber, item.source])).toEqual([
      ["idea", idea.idea.number, "created"],
      ["milestone", null, "created"],
    ]);
  });

  it("refuses a thread naming neither or both before anything is written", async () => {
    const facts = workspaceFacts();
    const both = await call("create_task", { title: "Never written", thread: { binding: "x", collection: "thr_x" } });
    expect(both.isError).toBe(true);
    expect(both.content[0]!.text).toContain("exactly one of binding");
    const neither = await call("checkout_task", { ref: "APP-1", thread: {} });
    expect(neither.isError).toBe(true);
    const long = await call("create_task", { title: "Never written either", thread: { binding: "x".repeat(513) } });
    expect(long.isError).toBe(true);
    expect(long.content[0]!.text).toContain("at most 512 characters");
    const longKey = await call("capture_idea", { title: "Never captured", thread: { collection: `thr_${"x".repeat(300)}` } });
    expect(longKey.isError).toBe(true);
    expect(workspaceFacts()).toEqual(facts);
  });

  it("keeps the claim when tracking fails, and says how to recover in the result and the text", async () => {
    const ticket = await okCall("create_task", { title: "Claimed with a bad key" });
    const result = await call("checkout_task", { ref: ticket.identifier, thread: { collection: "thr_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } });
    expect(result.isError).toBeFalsy();
    const payload = result.structuredContent as Payload;
    expect(payload.status).toBe("in_progress");
    expect(payload.checkoutAgent).toBe(AGENT);
    expect(payload.thread).toMatchObject({ collection: null, bound: false, added: false, tracked: false, error: { code: "not_found" } });
    expect(payload.thread.recovery).toBe(`Call follow_items with refs ["${ticket.identifier}"] and no thread to save it in a new list, then carry the key it returns.`);
    const note = result.content.map((block) => block.text).find((text) => text?.startsWith("note: "));
    expect(note).toContain("the write succeeded but was not followed");
    expect(note).toContain(ticket.identifier);
    // The recovery it names works as written.
    const recovered = await okCall("follow_items", { refs: [ticket.identifier] });
    expect(recovered).toMatchObject({ created: true, added: [ticket.identifier], total: 1 });
  });
});

describe("following and removing existing work", () => {
  it("follows and removes tickets, epics, milestones, ideas and linked pull requests", async () => {
    const epic = store.createIssue({ title: "An epic", kind: "epic" });
    const ticket = store.createIssue({ title: "A ticket", parent: epic.identifier });
    const milestone = store.milestones().create({ title: "January" }, "person");
    if (milestone.preview) throw new Error("unreachable");
    const idea = store.plan().capture({ title: "An idea", brief: null, parent: null, sparkedBy: null }, "person");
    const url = "https://github.com/team/repo/pull/12";
    store.externalLinks().link(
      ticket.id,
      { ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "12", kind: "pull_request" }, key: "team/repo#12", url },
      "person",
    );
    const refs = [ticket.identifier, epic.identifier, milestone.milestone.identifier, idea.number!, url];

    const facts = workspaceFacts();
    const followed = await okCall("follow_items", { thread: { binding: "conversation-f" }, refs: [...refs, "APP-999"] });
    expect(followed).toMatchObject({ bound: true, created: true, added: refs, alreadyFollowed: [], missing: ["APP-999"], total: 5 });
    const again = await okCall("follow_items", { thread: { collection: followed.collection }, refs: [ticket.id] });
    expect(again).toMatchObject({ collection: followed.collection, created: false, added: [], alreadyFollowed: [ticket.id], total: 5 });

    const list = await listed({ binding: "conversation-f" });
    expect(list.items.map((item: Payload) => [item.kind, item.issueKind, item.source])).toEqual([
      ["issue", "task", "followed"],
      ["issue", "epic", "followed"],
      ["issue", "milestone", "followed"],
      ["issue", "idea", "followed"],
      ["pull_request", null, "followed"],
    ]);
    expect(list.items[3]).toMatchObject({ ideaNumber: idea.number, title: "An idea" });
    expect(list.items[4]).toMatchObject({ key: "team/repo#12", url, ticket: ticket.identifier, available: true });

    // Another conversation's selection, to prove removal touches only this one.
    await okCall("follow_items", { thread: { binding: "conversation-g" }, refs: [ticket.identifier] });

    const removed = await okCall("unfollow_items", { thread: { binding: "conversation-f" }, refs: [ticket.identifier, url, "APP-999"] });
    expect(removed).toMatchObject({ removedCount: 2, removed: [ticket.identifier, url], notFollowed: [], missing: ["APP-999"], total: 3 });
    const twice = await okCall("unfollow_items", { thread: { binding: "conversation-f" }, refs: [ticket.identifier] });
    expect(twice).toMatchObject({ removedCount: 0, notFollowed: [ticket.identifier], total: 3 });
    const cleared = await okCall("unfollow_items", { thread: { binding: "conversation-f" }, all: true });
    expect(cleared).toMatchObject({ collection: followed.collection, removedCount: 3, total: 0 });
    expect((await listed({ binding: "conversation-f" })).collection).toBe(followed.collection);
    expect(identifiers(await listed({ binding: "conversation-g" }))).toEqual([ticket.identifier]);
    // Following and removing wrote nothing in the workspace: no ticket, gate, queue row or journal entry.
    expect(workspaceFacts()).toEqual(facts);
  });

  it("refuses to follow when nothing resolves, writing nothing", async () => {
    const collections = hubCollections();
    const result = await call("follow_items", { refs: ["APP-404", "https://github.com/team/repo/pull/404"] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("ERROR(not_found)");
    expect(hubCollections()).toBe(collections);
  });

  it("removes an item whose record has gone, or a pull request since unlinked, by what the list shows", async () => {
    const gone = store.createIssue({ title: "Removed record" });
    const owner = store.createIssue({ title: "Owner of a pull request" });
    const url = "https://github.com/team/repo/pull/31";
    store.externalLinks().link(
      owner.id,
      { ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "31", kind: "pull_request" }, key: "team/repo#31", url },
      "person",
    );
    const followed = await okCall("follow_items", { refs: [gone.identifier, url, owner.identifier] });
    const resource = store.db.prepare("SELECT id FROM external_resources WHERE url = ?").get(url) as { id: string };
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(gone.id);
    store.externalLinks().unlink(owner.id, resource.id, "person");
    const removed = await okCall("unfollow_items", { thread: { collection: followed.collection }, refs: [gone.id, url, "APP-404"] });
    expect(removed).toMatchObject({ removedCount: 2, removed: [gone.id, url], missing: ["APP-404"], total: 1 });
    expect(identifiers(await listed({ collection: followed.collection }))).toEqual([owner.identifier]);
  });

  it("never repeats a URL's query or fragment", async () => {
    const signed = "https://example.com/pull/9?sig=SIGNED-VALUE#access_token=FRAGMENT-VALUE";
    const refused = await call("follow_items", { refs: [signed] });
    expect(refused.isError).toBe(true);
    const ticket = store.createIssue({ title: "Followed beside a signed link" });
    const partial = await call("follow_items", { refs: [ticket.identifier, signed] });
    const oneOff = await call("list_thread", { refs: [ticket.identifier, signed] });
    for (const result of [refused, partial, oneOff]) {
      expect(JSON.stringify(result)).not.toMatch(/SIGNED-VALUE|FRAGMENT-VALUE|sig=|access_token/);
      expect(JSON.stringify(result)).toContain("https://example.com/pull/9");
    }
  });

  it("keeps an item whose record has gone without breaking the rest of the list", async () => {
    const gone = store.createIssue({ title: "Soon gone" });
    const kept = store.createIssue({ title: "Kept" });
    const followed = await okCall("follow_items", { refs: [gone.identifier, kept.identifier] });
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(gone.id);
    const list = await listed({ collection: followed.collection });
    expect(list.items.map((item: Payload) => [item.id, item.available, item.identifier])).toEqual([
      [gone.id, false, null],
      [kept.id, true, kept.identifier],
    ]);
  });
});

describe("a host without a reliable conversation identifier", () => {
  it("opens a one-off list from explicit references, saving nothing", async () => {
    const a = store.createIssue({ title: "One-off A" });
    const b = store.createIssue({ title: "One-off B" });
    const collections = hubCollections();
    const items = hubItems();
    const list = await okCall("list_thread", { refs: [a.identifier, b.id, a.id, "APP-404"], limit: 1 });
    expect(list).toMatchObject({ collection: null, bound: false, saved: false, total: 2, next: 1, missing: ["APP-404"] });
    expect(identifiers(list)).toEqual([a.identifier]);
    const page2 = await okCall("list_thread", { refs: [a.identifier, b.id, a.id, "APP-404"], limit: 1, after: list.next });
    expect(identifiers(page2)).toEqual([b.identifier]);
    expect(page2.next).toBeNull();
    expect([hubCollections(), hubItems()]).toEqual([collections, items]);
  });

  it("saves a list under a new key and resumes it from that key alone", async () => {
    const a = store.createIssue({ title: "Saved A" });
    const saved = await okCall("follow_items", { refs: [a.identifier] });
    expect(saved).toMatchObject({ collection: expect.stringMatching(/^thr_[A-Za-z0-9_-]{32}$/), bound: false, created: true, added: [a.identifier], total: 1 });
    const resumed = await listed({ collection: saved.collection });
    expect(resumed).toMatchObject({ collection: saved.collection, bound: false, saved: true, total: 1 });
    // A create that carries the key follows into the same list.
    const created = await okCall("create_task", { title: "Saved B", thread: { collection: saved.collection } });
    expect(created.thread).toEqual({ collection: saved.collection, bound: false, added: true, tracked: true });
    expect(identifiers(await listed({ collection: saved.collection }))).toEqual([a.identifier, created.identifier]);
  });
});

describe("isolation", () => {
  it("keeps conversations, workspaces and hosts apart, and a guessed key resolves nothing", async () => {
    const shared = store.createIssue({ title: "Shared ticket" });
    const one = await okCall("follow_items", { thread: { binding: "iso-one" }, refs: [shared.identifier] });
    const two = await okCall("follow_items", { thread: { binding: "iso-two" }, refs: [shared.identifier] });
    expect(one.collection).not.toBe(two.collection);
    await okCall("unfollow_items", { thread: { binding: "iso-one" }, refs: [shared.identifier] });
    expect((await listed({ binding: "iso-two" })).total).toBe(1);

    // The same binding in another workspace is another selection; the key does not cross over.
    const web = otherStore.createIssue({ title: "Web ticket" });
    const inWeb = await okCall("follow_items", { thread: { binding: "iso-two" }, refs: [web.identifier], ws: "web" });
    expect(inWeb.collection).not.toBe(two.collection);
    const crossed = await call("list_thread", { thread: { collection: two.collection }, ws: "web" });
    expect(crossed.isError).toBe(true);
    expect(crossed.content[0]!.text).toContain("ERROR(not_found)");
    const crossedFollow = await call("follow_items", { thread: { collection: two.collection }, refs: [web.identifier], ws: "web" });
    expect(crossedFollow.isError).toBe(true);

    // Another host resolves neither the key nor the binding.
    const elsewhere = await call("list_thread", { thread: { collection: two.collection } }, otherHost);
    expect(elsewhere.isError).toBe(true);
    expect((await okCall("list_thread", { thread: { binding: "iso-two" } }, otherHost)).total).toBe(0);

    // A guessed, well-formed key answers the same as a malformed one.
    for (const guess of ["thr_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", "thr_short", "../hub.db"]) {
      const result = await call("list_thread", { thread: { collection: guess } });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("No conversation selection matches that key in workspace app.");
    }
  });

  it("never echoes the host's conversation identifier", async () => {
    const binding = "host-conversation-identifier-7f3a";
    const created = await call("create_task", { title: "Echo check", thread: { binding } });
    const followed = await call("follow_items", { thread: { binding }, refs: ["APP-1"] });
    const list = await call("list_thread", { thread: { binding } });
    for (const result of [created, followed, list]) expect(JSON.stringify(result)).not.toContain(binding);
  });
});
