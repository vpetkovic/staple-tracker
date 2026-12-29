import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { HOST_METHODS, type Capability } from "../src/core/plugins/compatibility.js";
import { createHostHandlers, type HostContext } from "../src/core/plugins/host-methods.js";

const id = "demo.tools";
const invocationId = "call";
const own = "plugin.demo.tools.note";
let store: WorkspaceStore, home: string, ref: string;
let context: HostContext;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "host-"));
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "demo", "DEMO");
  ref = store.createIssue({ title: "Example" }).identifier;
  context = { id, store, home, scope: "workspace", grants: [...HOST_METHODS], isActive: () => true,
    invocation: { type: "command", invocationId, access: "write" } };
});
afterEach(() => { store.db.close(); rmSync(home, { recursive: true, force: true }); });

const scenarios = ["no grant", "machine", "expired", "read command", "foreign key", "idea", "instruction", "resolved"] as const;
// A grant to read ordinary documents includes other namespaces and instructions.
// Extraneous selectors are always invalid. A resolved ticket remains readable
// and accepts the same comments and ordinary notes as the underlying store.
const allowed: Record<Capability, boolean[]> = {
  "task.read":     [false, false, false, true,  false, false, false, true],
  "task.list":     [false, false, false, true,  false, false, false, true],
  "document.read": [false, false, false, true,  true,  false, true,  true],
  "comment.add":   [false, false, false, false, false, false, false, true],
  "document.put":  [false, false, false, false, false, false, false, true],
  "state.get":     [false, false, false, true,  false, false, false, true],
  "state.put":     [false, false, false, false, false, false, false, true],
};
function params(method: Capability): Record<string, unknown> {
  return { invocationId, ...{
    "task.read": { ref }, "task.list": {}, "document.read": { ref, key: own }, "state.get": {},
    "comment.add": { ref, body: "hi" }, "document.put": { ref, name: "note", body: "body", baseRevision: 0 },
    "state.put": { baseRevision: 0, value: { count: 1 } },
  }[method] };
}
const signal = new AbortController().signal;
for (const method of HOST_METHODS) {
  it.each(scenarios)(method + " enforces %s", async scenario => {
    const input = params(method);
    switch (scenario) {
      case "no grant": context.grants = []; break;
      case "machine": context.scope = "machine"; break;
      case "expired": input.invocationId = "dead"; break;
      case "read command": context.invocation = { type: "command", invocationId, access: "read" }; break;
      case "foreign key":
        store.putDocument(ref, "plugin.other.tools.note", "other");
        input[method === "document.put" ? "name" : "key"] = "plugin.other.tools.note";
        break;
      case "idea":
        store.plan().upgradeRecords();
        input.ref = store.plan().capture({ title: "Future" }, "owner", { person: { via: "plan_view" } }).id;
        break;
      case "instruction":
        store.putDocument(ref, own, "rules", { instructions: true });
        if (method === "document.put") input.baseRevision = 1;
        else if (method !== "document.read") input.instructions = true;
        break;
      case "resolved": store.db.prepare("UPDATE issues SET status='done' WHERE identifier=?").run(ref); break;
    }
    if (method === "document.read" && scenario !== "instruction") store.putDocument(ref, own, "original");
    const call = Promise.resolve().then(() => createHostHandlers(context)[method](input as never, signal));
    if (allowed[method][scenarios.indexOf(scenario)]) await expect(call).resolves.toBeDefined();
    else await expect(call).rejects.toMatchObject({ name: "StapleError" });
    if (scenario === "instruction") expect(store.getDocument(ref, own)).toMatchObject({ instructions: true, body: "rules" });
  });
}
it("exposes exactly seven methods and rejects extra workspace, actor and lifecycle parameters", async () => {
  const handlers = createHostHandlers(context);
  expect(Object.keys(handlers).sort()).toEqual(Object.keys(allowed).sort());
  for (const name of ["claim", "queue", "gate", "status", "plugins.enable", "constructor", "__proto__"])
    expect(name in handlers).toBe(false);
  for (const extra of [{ ws: "other" }, { author: "owner" }, { status: "done" }, { instructions: true }])
    await expect(handlers["comment.add"]({ ...params("comment.add"), ...extra } as never, signal)).rejects.toThrow();
  expect(store.listComments(ref)).toHaveLength(0);
});
it("filters plan records, returns public pages only and bounds bodies", async () => {
  store.plan().upgradeRecords();
  const idea = store.plan().capture({ title: "Future" }, "owner", { person: { via: "plan_view" } });
  const horizon = store.plan().view().horizons[0]!;
  store.createIssue({ title: "Second" });
  const h = createHostHandlers(context);
  const page = await h["task.list"]({ invocationId, limit: 1 }, signal);
  expect(page.items).toHaveLength(1);
  expect(Object.keys(page.items[0]!).sort()).toEqual(["category", "id", "identifier", "kind", "status", "title"]);
  const next = await h["task.list"]({ invocationId, cursor: page.nextCursor! }, signal);
  expect(next.items).toHaveLength(1);
  expect(next.nextCursor).toBeNull();
  for (const target of [idea.id, horizon.id]) {
    await expect(h["task.read"]({ invocationId, ref: target }, signal)).rejects.toThrow();
    await expect(h["document.put"]({ invocationId, ref: target, name: "note", baseRevision: 0, body: "bad" }, signal)).rejects.toThrow();
  }
  store.putDocument(ref, own, "x".repeat(262145));
  await expect(h["document.read"]({ invocationId, ref, key: own }, signal)).rejects.toThrow();
});
it("namespaces documents, checks revisions, bounds the composed key and records the caller", async () => {
  context.invocation = { type: "command", invocationId, access: "write", caller: "operator" };
  const put = createHostHandlers(context)["document.put"];
  const input = { invocationId, ref, name: "note", baseRevision: 0, body: "first" };
  expect(await put(input, signal)).toEqual({ revision: 1 });
  expect(store.getDocument(ref, own)).toMatchObject({ instructions: false, author: "plugin:" + id });
  await expect(put(input, signal)).rejects.toMatchObject({ code: "revision_conflict" });
  await expect(put({ ...input, baseRevision: undefined } as never, signal)).rejects.toThrow();
  await expect(put({ ...input, name: "x".repeat(64) }, signal)).rejects.toThrow();
  expect(await put({ ...input, baseRevision: 1, body: "second" }, signal)).toEqual({ revision: 2 });
  expect(store.db.prepare("SELECT change_summary FROM document_revisions WHERE revision=2").get()?.change_summary).toContain("operator");
});
it("attributes comments and derives distinct stable event retry keys under a shared write budget", async () => {
  context.invocation = { type: "event", invocationId, deliveryKey: "local:abc:task.created", subscription: "notify" };
  const add = { invocationId, ref, body: "hello" };
  const first = createHostHandlers(context);
  const a = await first["comment.add"](add, signal);
  const b = await first["comment.add"](add, signal);
  expect(a).not.toEqual(b);
  const retry = createHostHandlers(context);
  expect(await retry["comment.add"](add, signal)).toEqual(a);
  expect(await retry["comment.add"](add, signal)).toEqual(b);
  expect(store.listComments(ref)).toHaveLength(2);
  for (const c of store.listComments(ref)) expect(c).toMatchObject({ author: "plugin:" + id, authorType: "system", idempotencyKey: expect.stringMatching(/^plugin:demo.tools:/) });
  for (let i = 2; i < 5; i++) await first["state.put"]({ invocationId, baseRevision: i - 2, value: i }, signal);
  await expect(first["comment.add"](add, signal)).rejects.toThrow(/budget/);
});
it("isolates explicit retry keys by plugin and rejects cancelled or revoked access", async () => {
  const add = { invocationId, ref, body: "hello", idempotencyKey: "one" };
  const first = createHostHandlers(context);
  const other = createHostHandlers({ ...context, id: "other.tools" });
  const result = await first["comment.add"](add, signal);
  expect(await first["comment.add"](add, signal)).toEqual(result);
  expect(await other["comment.add"](add, signal)).not.toEqual(result);
  await expect(first["comment.add"](add, AbortSignal.abort())).rejects.toThrow();
  await expect(createHostHandlers({ ...context, isActive: () => false })["comment.add"](add, signal)).rejects.toThrow();
});

it("rejects a plugin echoing configured credentials into comments, documents or state", async () => {
  const dummy = "example-credential-only";
  const handlers = createHostHandlers({ ...context, secrets: [dummy] });
  for (const method of ["comment.add", "document.put", "state.put"] as const) {
    const input = { ...params(method), [method === "state.put" ? "value" : "body"]: "example: " + dummy };
    await expect(handlers[method](input as never, signal)).rejects.toMatchObject({ code: "forbidden" });
  }
  expect(store.listComments(ref)).toHaveLength(0);
  expect(store.listDocuments(ref)).toHaveLength(0);
  expect(await handlers["state.get"]({ invocationId }, signal)).toEqual({ revision: 0, value: null });
});
it("never shows or writes to a ticket a person voided", async () => {
  const { id: gone } = store.createIssue({ title: "Filed by mistake" });
  store.putDocument(gone, own, "original");
  store.setSetting("labs.retraction", true, "owner", { via: "settings" });
  store.voids().void(gone, { reason: "Filed twice" }, "owner", { person: { via: "test" } });
  const handlers = createHostHandlers(context);
  const { items } = await handlers["task.list"]({ invocationId }, signal);
  expect(items.map(item => item.title)).toEqual(["Example"]);
  for (const method of ["task.read", "document.read", "comment.add", "document.put"] as const)
    await expect(Promise.resolve().then(() => handlers[method]({ ...params(method), ref: gone } as never, signal)), method)
      .rejects.toMatchObject({ code: expect.stringMatching(/^(forbidden|not_found)$/) });
});
it("lists open tasks by default and finished ones by category, whatever the workspace calls them", async () => {
  store.addStatus({ id: "shipped", label: "Shipped", category: "done" });
  const { identifier } = store.createIssue({ title: "Released" });
  store.db.prepare("UPDATE issues SET status = 'shipped' WHERE identifier = ?").run(identifier);
  const list = createHostHandlers(context)["task.list"];
  const titles = async (categories?: ["done"] | ["cancelled"]) => (await list({ invocationId, categories }, signal)).items.map(i => i.title);
  expect(await titles()).toEqual(["Example"]);
  expect(await titles(["done"])).toEqual(["Released"]);
  expect(await titles(["cancelled"])).toEqual([]);
});
it("keeps the documents of an epic that came from an idea out of reach, plan included", async () => {
  const person = { person: { via: "plan_view" } } as const;
  const plan = store.plan();
  plan.upgradeRecords();
  const idea = plan.capture({ title: "Shaped", maturity: "shaped", plan: READY_PLAN }, "owner", person);
  const epic = plan.promote(idea.id, "owner", person).id;
  expect(store.getIssue(epic).kind).toBe("epic");
  store.putDocument(epic, own, "Kept by the person");
  const handlers = createHostHandlers(context);
  for (const method of ["document.read", "document.put"] as const)
    await expect(Promise.resolve().then(() => handlers[method]({ ...params(method), ref: epic, ...(method === "document.put" && { baseRevision: 1 }) } as never, signal)), method)
      .rejects.toMatchObject({ code: "forbidden" });
  expect(store.getDocument(epic, own).body).toBe("Kept by the person");
});

it("returns long titles in reads and pages without splitting a surrogate pair", async () => {
  const prefix = "b".repeat(4095);
  const title = prefix + "🚀 and beyond";
  const task = store.createIssue({ title });
  const handlers = createHostHandlers(context);
  expect(await handlers["task.read"]({ invocationId, ref: task.id }, signal)).toMatchObject({ title: prefix });
  const page = await handlers["task.list"]({ invocationId }, signal);
  expect(page.items.map(item => item.title).sort()).toEqual(["Example", prefix]);
  expect(store.getIssue(task.id).title).toBe(title);
});
