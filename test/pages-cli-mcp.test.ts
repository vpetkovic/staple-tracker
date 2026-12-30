import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { cleanEnv, cliEnvelope, mcpEnvelope, runCli, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { ERROR_CONTRACT } from "./fixtures/error-contract.js";
import { cliNodeArgs, preloadRelatePostWriteNodeOptions } from "./fixtures/test-bundles.js";

const home = mkdtempSync(join(tmpdir(), "pages-surfaces-"));
const ws = "orchard";
const file = join(home, "draft.md");
const env = { STAPLE_HOME: home, STAPLE_LABS: "", STAPLE_AGENT: "editor" };
let store: WorkspaceStore;
let dbPath: string;
let mcp: McpHarness;

function cli(...args: string[]) {
  const result = runCli([...args, "--ws", ws, "--json"], env);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
const page = (...args: string[]) => cli("page", ...args);
const refused = (...args: string[]) => cliEnvelope(runCli(["page", ...args, "--ws", ws, "--json"], env));
const call = (name: string, args: Record<string, unknown>) => mcp.call(name, { ws, ...args });
async function tool(name: string, args: Record<string, unknown>) {
  const result = await call(name, args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  expect(result.structuredContent).toEqual(toolPayload(result));
  return result.structuredContent!;
}

beforeAll(async () => {
  const init = runCli(["init", "--global", ws], env);
  expect(init.status, init.stderr).toBe(0);
  process.env.STAPLE_HOME = home;
  ({ store, dbPath } = resolveWorkspace({ ws }));
  writeFileSync(file, "First margin");
  updateConfig(home, { humanName: "Sam", labs: { pages: true } });
  mcp = await startMcpClient({ home, cwd: home, env: { STAPLE_LABS: "" } });
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  store?.db.close();
  rmSync(home, { recursive: true, force: true });
});

it("keeps tools listed but refuses every page action while off and omits even existing links", async () => {
  const ref = store.createIssue({ title: "Read" }).identifier;
  store.pages().putPage("private", "Only on request");
  store.pages().linkPage("private", ref);
  updateConfig(home, { labs: { pages: false } });
  try {
    const expected = ERROR_CONTRACT.featureOff("pages", "computer", "experimental", "staple labs on pages --person");
    const result = runCli(["page", "ls", "--json"], env);
    expect(result.status).toBe(22);
    expect(cliEnvelope(result)).toMatchObject(expected);
    expect(runCli(["help"], env).stdout).not.toContain("page ls");
    const tools = (await mcp.client.listTools()).tools;
    for (const [name, args] of Object.entries({
      search_pages: {}, get_page: { name: "private" }, put_page: { name: "private", body: "edit" }, link_page: { name: "private", ref },
    })) {
      expect(tools.find(t => t.name === name)?.description).toMatch(/^Labs experiment/);
      expect(mcpEnvelope(await call(name, args))).toMatchObject(expected);
    }
    expect(await tool("get_task", { ref, include_documents: true })).not.toHaveProperty("pages");
    expect(cli("show", ref)).not.toHaveProperty("pages");
  } finally {
    updateConfig(home, { labs: { pages: true } });
  }
  expect(await tool("get_task", { ref })).toHaveProperty("pages.0.name", "private");
});

it("reads files and stdin, checks bases, and edits details without replacing history", () => {
  expect(runCli(["help"], env).stdout).toContain("page ls");
  expect(runCli(["page", "--help"], env).stdout).toContain("--pin");
  const project = store.projects().create({ name: "Sales" }, "Sam");
  const first = page("prices", "--put", file, "--title", "Prices", "--project", project.id, "--tag", "a", "--tag", "b", "--agent", "Lee");
  expect(first).toMatchObject({ body: "First margin", revision: 1, tags: ["a", "b"], author: "Lee" });
  expect(page("ls", "--project", project.id, "--tag", "a")).toMatchObject({ activeCount: 1, pages: [{ name: "prices" }] });
  expect(refused("prices", "--put", file).code).toBe("revision_conflict");
  const input = "New margin\n";
  const result = spawnSync(process.execPath, cliNodeArgs(["--ws", ws, "page", "prices", "--put", "-", "--base", "1", "--summary", "Raise", "--json"]),
    { cwd: home, env: cleanEnv(env), input, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(page("prices")).toMatchObject({ body: input, changeSummary: "Raise" });
  expect(refused("prices", "--put", file, "--base", "1")).toMatchObject({ code: "revision_conflict", detail: { currentRevision: 2 } });
  for (const revision of ["1", first.revisionId]) expect(page("prices", "--revision", revision).body).toBe(first.body);
  expect(page("prices", "--details", "--title", "Quotes", "--project", "none", "--tag", "c"))
    .toMatchObject({ revision: 2, title: "Quotes", projectId: null, tags: ["c"] });
  expect(refused("prices", "--details", "--name", "other").code).toBe("validation");
  expect(refused("prices", "--put", file, "--archive", "--person").code).toBe("validation");
  for (const name of ["link", "search", "ls", "promote", "unlink", "history"]) expect(refused(name, "--put", file).code).toBe("validation");
  expect(refused("missing", "--put", join(home, "missing")).code).toBe("not_found");
  expect(refused("missing", "--put", home).code).toBe("validation");
}, 30_000);

it("promotes without changing the ticket document, searches separately, and annotates pins", () => {
  const ref = store.createIssue({ title: "Research" }).identifier;
  cli("doc", ref, "notes", "--put", file);
  expect(page("promote", ref, "notes", "--name", "rates", "--tag", "cost")).toMatchObject({ name: "rates", body: "First margin" });
  expect(cli("show", ref).pages).toMatchObject([{ linkKind: "live", name: "rates" }]);
  expect(page("link", "rates", ref, "--pin")).toMatchObject({ mode: "pinned", revision: 1 });
  page("rates", "--put", file, "--base", "1");
  expect(page("rates", "--revisions")).toMatchObject([{ revision: 2, pinnedBy: [] }, { revision: 1, pinnedBy: [{ identifier: ref }] }]);
  expect(page("link", "rates", ref, "--pin", "1").behind).toBe(1);
  // Repeating a link without a mode cannot silently move an existing pin.
  expect(page("link", "rates", ref).mode).toBe("pinned");
  expect(runCli(["page", "rates", "--revisions", "--ws", ws], env).stdout).toContain(`pinned by ${ref}`);
  page("unlink", "rates", ref);
  expect(page("link", "rates", ref).mode).toBe("live");
  page("unlink", "rates", ref);
  expect(cli("show", ref).pages).toEqual([]);
  expect(cli("doc", ref, "notes")).toMatchObject({ body: "First margin", revision: 1 });
  expect(page("search", "margin", "--tag", "cost", "--limit", "1", "--include-ticket-docs")).toMatchObject({
    pages: [{ name: "rates", snippet: expect.arrayContaining([{ text: "margin", match: true }]) }],
    ticketDocuments: [{ identifier: ref, key: "notes" }],
  });
  expect(page("search", "margin").ticketDocuments).toEqual([]);
  const text = runCli(["page", "search", "margin", "--tag", "cost", "--include-ticket-docs", "--ws", ws], env);
  expect(text.stdout).toContain("**margin**");
  expect(text.stdout).toContain(`${ref}/notes`);
}, 30_000);

it("requires a person for every lifecycle decision and writes reverts and restores forward", () => {
  page("manual", "--put", file);
  page("manual", "--put", file, "--base", "1");
  for (const action of ["--archive", "--unarchive", "--retract", "--restore", "--revert"]) {
    const args = action === "--revert" ? [action, "1", "--reason", "Mistake"] : action === "--retract" ? [action, "--reason", "Mistake"] : [action];
    expect(refused("manual", ...args).message).toMatch(/--person/);
  }
  expect(page("manual", "--archive", "--person").archivedBy).toBe("Sam");
  expect(page("ls", "--archived")).toMatchObject({ archivedCount: 1, pages: [{ name: "manual" }] });
  page("manual", "--unarchive", "--person");
  expect(refused("manual", "--revert", "1", "--person").code).toBe("validation");
  expect(page("manual", "--revert", "1", "--reason", "Wrong", "--person")).toMatchObject({ revision: 3, author: "Sam" });
  expect(refused("manual", "--retract", "--base", "2", "--reason", "Wrong", "--person").code).toBe("revision_conflict");
  expect(page("manual", "--retract", "--reason", "Wrong", "--person")).toMatchObject({ state: "retracted", body: "" });
  expect(runCli(["page", "manual", "--revision", "1", "--ws", ws], env).stdout).toContain("First margin");
  expect(page("ls", "--retracted").pages).toMatchObject([{ name: "manual" }]);
  expect(page("ls", "--all").retractedCount).toBe(1);
  expect(page("manual", "--restore", "--person")).toMatchObject({ state: "active", body: "First margin", revision: 5 });
}, 30_000);

it("uses attributed MCP writes, explicit reads, ranked or latest search and body-free task metadata", async () => {
  const ref = store.createIssue({ title: "Release" }).identifier;
  store.putDocument(ref, "memo", "Ticket text");
  const name = "release";
  const body = "Hidden release checklist";
  const actor = "Lee";
  const link = { name, ref, actor };
  expect(mcpEnvelope(await call("put_page", { name, body })).message).toContain("actor");
  expect(mcpEnvelope(await call("link_page", { name, ref })).message).toContain("actor");
  const first = await tool("put_page", { name, body, actor, title: "Ship", tags: ["ops"], summary: "Draft" });
  expect(first).toMatchObject({ revision: 1, author: actor });
  const upperId = String(first.revisionId).toUpperCase();
  const live = await tool("link_page", link);
  expect(live).toMatchObject({ mode: "live" });
  expect(live).not.toHaveProperty("body");
  const pinned = await tool("link_page", { ...link, mode: "pinned", revision: upperId });
  expect(pinned).toMatchObject({ mode: "pinned", revisionId: first.revisionId });
  expect(pinned).not.toHaveProperty("body");
  for (const extra of [{ mode: "live" }, { revision: 1 }]) {
    expect(mcpEnvelope(await call("link_page", { ...link, action: "unlink", ...extra })).code).toBe("validation");
  }
  expect(await tool("link_page", link)).toMatchObject({ mode: "pinned" });
  expect(mcpEnvelope(await call("link_page", { ...link, mode: "live", revision: 1 })).code).toBe("validation");
  const edit = { actor, name, body: "New checklist text" };
  expect(mcpEnvelope(await call("put_page", edit)).code).toBe("revision_conflict");
  await tool("put_page", { ...edit, base_revision: upperId });
  expect(mcpEnvelope(await call("put_page", { ...edit, base_revision: 1 })).code).toBe("revision_conflict");
  for (const query of [undefined, "", " "]) {
    expect(await tool("search_pages", { query, limit: 1, include_ticket_docs: true })).toMatchObject({ pages: [{ name }], ticketDocuments: [] });
  }
  expect(await tool("search_pages", { query: "checklist", tag: "ops" })).toMatchObject({ pages: [{ name, matchedTerms: ["checklist"] }] });
  const read = await tool("get_page", { name, revision: 1, include_links: true, include_revisions: true });
  expect(read).not.toHaveProperty("links.0.body");
  expect(read).toMatchObject({
    body, links: [{ identifier: ref, behind: 1 }], revisions: [{ revision: 2 }, { revision: 1 }],
  });
  expect(await tool("get_page", { name })).toMatchObject({ body: edit.body });
  expect(await tool("get_page", { name, revision: upperId })).toMatchObject({ body });
  expect(await tool("search_pages", { query: "ticket", include_ticket_docs: true })).toMatchObject({
    ticketDocuments: [{ identifier: ref, key: "memo" }],
  });
  const metadata = { name, title: "Ship", linkKind: "pinned", revision: 1, revisionId: first.revisionId,
    state: "active", latestRevision: 2, behind: 1, changeSummary: "Draft", tokens: 6 };
  for (const include_documents of [false, true]) {
    const result = await call("get_task", { ref, include_documents });
    expect(JSON.stringify(result)).not.toContain(body);
    expect(JSON.stringify(result)).not.toContain(edit.body);
    expect(result.structuredContent?.pages).toEqual([metadata]);
    if (include_documents) expect(result.structuredContent?.documents).toMatchObject([{ body: "Ticket text" }]);
  }
  expect(cli("show", ref).pages).toEqual([metadata]);
  store.updateIssue(ref, { status: "done" }, "Sam");
  expect((await tool("get_task", { ref })).pages).toEqual([{ ...metadata, behind: 0 }]);
  page(name, "--retract", "--reason", "Expired", "--person");
  expect((await tool("get_task", { ref })).pages).toMatchObject([{ state: "retracted", retractedReason: "Expired", tokens: 0 }]);
  expect(await tool("link_page", { ...link, action: "unlink" })).toMatchObject({ unlinked: true });
  expect((await tool("get_task", { ref })).pages).toEqual([]);
}, 30_000);

it("targets a database by path and renders active pages as a table", () => {
  const args = ["--db", dbPath, "page"];
  expect(runCli([...args, "quickstart", "--put", file], env).status).toBe(0);
  const listing = runCli([...args, "ls"], env).stdout;
  expect(listing).toMatch(/Name\s+Rev\s+State\s+Title/);
  expect(listing).toMatch(/quickstart\s+r1\s+active/);
  expect(refused("quickstart", "--revision", "1", "--revisions").code).toBe("validation");
  expect(refused("search", "margin", "--limit", "1.5").code).toBe("validation");
});

it("uses the server identity and keeps page writes local and live metadata body-free", async () => {
  const server = await startMcpClient({
    home, cwd: home, agent: "server-editor", env: { NODE_OPTIONS: preloadRelatePostWriteNodeOptions() },
  });
  try {
    const ref = store.createIssue({ title: "Track the latest" }).identifier;
    const name = "latest";
    const created = await server.call("put_page", { ws, name, body: "Live page text" });
    expect(created.structuredContent).toMatchObject({ author: "server-editor" });
    expect((await server.call("link_page", { ws, name, ref })).structuredContent).toMatchObject({ mode: "live" });
    const latest = await server.call("put_page", { ws, name, body: "Another live page", base_revision: 1 });
    const context = await server.call("get_task", { ws, ref, include_documents: true });
    expect(JSON.stringify(context)).not.toContain("Another live page");
    expect(context.structuredContent?.pages).toEqual([{
      name, title: name, state: "active", linkKind: "live", revision: 2, revisionId: latest.structuredContent?.revisionId,
      latestRevision: 2, behind: 0, changeSummary: null, tokens: 5,
    }]);
    const writes = join(home, "post-writes");
    expect(existsSync(writes)).toBe(false);
    // Positive control: the same server does trigger a sync for a ticket document.
    expect((await server.call("put_document", { ws, ref, key: "notes", body: "Shared" })).isError).toBeFalsy();
    expect(readFileSync(writes, "utf8")).toBe(ws + "\n");
  } finally {
    await server.close();
  }
}, 30_000);

it("rejects conflicting filters and an empty details patch", () => {
  expect(refused("ls", "--archived", "--retracted").code).toBe("validation");
  expect(refused("ls", "--all", "--archived").code).toBe("validation");
  for (const args of [["ls"], ["search", "margin"]]) {
    expect(refused(...args, "--tag", "a", "--tag", "b").code).toBe("validation");
  }
  page("unchanged", "--put", file);
  expect(refused("unchanged", "--details").code).toBe("validation");
}, 30_000);

it("treats --pin as literal option text outside a link", () => {
  expect(page("literal", "--put", file, "--summary", "--pin", "--title", "--pin", "--tag", "--pin"))
    .toMatchObject({ changeSummary: "--pin", title: "--pin", tags: ["--pin"] });
  expect(page("literal", "--retract", "--reason", "--pin", "--person")).toMatchObject({ retractedReason: "--pin" });
});

it("rejects unused --person before asking for a configured name", () => {
  const ref = store.createIssue({ title: "Check identity" }).identifier;
  page("identity", "--put", file);
  page("link", "identity", ref);
  updateConfig(home, { humanName: "" });
  try {
    for (const args of [["identity"], ["identity", "--revisions"], ["identity", "--details", "--title", "Edited"], ["unlink", "identity", ref]]) {
      expect(refused(...args, "--person")).toMatchObject({ code: "validation", message: expect.stringContaining("--person does not apply") });
    }
    expect(refused("identity", "--archive", "--person")).toMatchObject({ code: "validation", message: expect.stringContaining("humanName") });
    expect(page("identity")).toMatchObject({ state: "active", title: "identity" });
    expect(cli("show", ref).pages).toMatchObject([{ name: "identity" }]);
  } finally {
    updateConfig(home, { humanName: "Sam" });
  }
}, 30_000);
