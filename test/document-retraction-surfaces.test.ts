/**
 * Reverting, retracting and restoring a document where people and agents do it: the CLI as real
 * child processes, MCP over stdio, and the web UI's HTTP server, all on one scratch workspace.
 * The rules themselves are the store's (`document-retraction.test.ts`); here, that each surface
 * asks them, says who asked, and refuses with `feature_off` while the experiment is off.
 */
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { REPO_ROOT, bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { mcpEnvelope, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { asForeignPage } from "./fixtures/foreign-page.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

const WS = "docs";
const AGENT = "agent-a";
const PERSON = "Mira Lane";

let home: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}
async function cli(...args: string[]): Promise<Ran> {
  const result = await spawnAsync(process.execPath, cliNodeArgs([...args, "--ws", WS]), {
    cwd: REPO_ROOT,
    env: bareEnv({ STAPLE_HOME: home, HOME: home, STAPLE_AGENT: AGENT }),
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}
const json = async (...args: string[]): Promise<Record<string, unknown>> => {
  const result = await cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
};
const refused = async (...args: string[]) => {
  const result = await cli(...args, "--json");
  return { status: result.status, ...(JSON.parse(result.stderr.trim().split("\n").at(-1)!) as { code: string; message: string }) };
};
const tool = async (name: string, args: Record<string, unknown>) => {
  const result = await mcp.call(name, { ws: WS, ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return toolPayload(result) as Record<string, unknown>;
};
/** `show_ticket`, whose text is prose. */
const shown = async (args: Record<string, unknown>) =>
  (await mcp.call("show_ticket", { ws: WS, ...args })) as unknown as { structuredContent: { ticket: Record<string, unknown> }; content: Array<{ text: string }> };
async function http(path: string, body?: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = { "content-type": "application/json", "x-staple-token": ui.token };
  const response = await fetch(`${origin}${path}`, body === undefined ? { headers } : { method: "POST", headers: asForeignPage(headers, origin), body: JSON.stringify({ ws: WS, ...body }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const store = <T>(run: (store: ReturnType<typeof resolveWorkspace>["store"]) => T): T => {
  const { store: opened } = resolveWorkspace({ ws: WS });
  try {
    return run(opened);
  } finally {
    opened.db.close();
  }
};
const labs = (on: boolean) => store((s) => s.setSetting("labs.retraction", on, PERSON, { via: "settings" }));

let ref = "";
let count = 0;

beforeAll(async () => {
  home = tempDir("document-retraction-surfaces");
  process.env.STAPLE_HOME = home;
  initWorkspace({ global: true, slug: WS }).store.db.close();
  mcp = await startMcpClient({ home, cwd: home, agent: AGENT });
  ui = startUiServer({ port: 0, hub: false, ws: WS });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  removeDir(home);
});

/** Each test has its own ticket, held by the agent, with two revisions of a `notes` it wrote. */
beforeEach(() => {
  labs(true);
  updateConfig(home, { humanName: PERSON });
  ref = store((s) => {
    const { identifier } = s.createIssue({ title: `Ticket ${(count += 1)}` });
    s.checkoutIssue(identifier, AGENT);
    s.putDocument(identifier, "notes", "right", { author: AGENT, instructions: true });
    s.putDocument(identifier, "notes", "wrong", { author: AGENT, instructions: false });
    return identifier;
  });
});

describe("staple doc", () => {
  it("reverts and retracts as the agent, and restores as the person", async () => {
    expect(await json("doc", ref, "notes", "--revert", "1", "--reason", "wrong text", "--base", "2")).toMatchObject({ key: "notes", revision: 3, instructions: true, revertedTo: 1 });
    expect((await cli("doc", ref, "notes", "--retract", "--reason", "not needed")).stdout).toContain(`notes retracted @ revision 4. The person can restore it if it still fits this record: staple doc ${ref} notes --restore --person`);
    expect(await refused("doc", ref, "notes")).toMatchObject({ status: 3, code: "not_found" });
    expect(await refused("doc", ref, "notes", "--restore")).toMatchObject({ status: 2, code: "validation" });
    expect(await json("doc", ref, "notes", "--restore", "--person")).toMatchObject({ revision: 5, instructions: true, restoredFrom: 3 });

    const history = await cli("doc", ref, "notes", "--revisions");
    expect(history.stdout.split("\n").slice(0, 3).map((line) => line.replace(/^(r\d+)  \S+  /, "$1 "))).toEqual([
      `r5 ${PERSON}  restore revision 3`,
      `r4 ${AGENT}  [retracted] not needed`,
      `r3 ${AGENT}  revert to revision 1: wrong text`,
    ]);
  }, 60_000);

  it("asks for a reason, one thing at a time, and a name for --person", async () => {
    expect(await refused("doc", ref, "notes", "--retract")).toMatchObject({ status: 2, message: expect.stringContaining("reason") });
    expect(await refused("doc", ref, "notes", "--retract", "--revert", "1", "--reason", "r")).toMatchObject({ status: 2, message: expect.stringContaining("one of") });
    expect(await refused("doc", ref, "notes", "--revert", "one", "--reason", "r")).toMatchObject({ status: 2, message: expect.stringContaining("revision number") });
    expect(await refused("doc", ref, "notes", "--reason", "r")).toMatchObject({ status: 2, message: expect.stringContaining("--retract") });
    expect(await refused("doc", ref, "notes", "--revert", "1", "--reason", "r", "--base", "1")).toMatchObject({ status: 7, code: "revision_conflict" });
    updateConfig(home, { humanName: "" });
    expect(await refused("doc", ref, "notes", "--retract", "--reason", "r", "--person")).toMatchObject({ status: 2, message: expect.stringContaining("humanName") });
  }, 60_000);

  it("shows what is retracted only when asked, whatever the experiment says", async () => {
    store((s) => s.retractDocument(ref, "notes", { reason: "not needed" }, AGENT));
    labs(false);
    const plain = await json("show", ref);
    expect(plain.documents).toEqual([]);
    expect(plain).not.toHaveProperty("retracted");
    expect((await json("show", ref, "--retracted")).retracted).toEqual({
      comments: [],
      documents: [{ key: "notes", title: null, revision: 3, by: AGENT, at: expect.any(String), reason: "not needed", restores: 2 }],
    });
    expect((await cli("show", ref)).stdout).not.toMatch(/retracted|not needed/);
    // One listing: a comment retracted on the ticket is beside it, on every surface that asks.
    labs(true);
    const comment = store((s) => {
      const { id } = s.addComment(ref, "also wrong", AGENT, "agent");
      return s.retractComment(id, { reason: "misleading" }, AGENT);
    });
    labs(false);
    const both = store((s) => s.retractedOutput(ref));
    expect(both).toMatchObject({ comments: [{ id: comment.id }], documents: [{ key: "notes" }] });
    expect((await json("show", ref, "--retracted")).retracted).toEqual(both);
    expect((await tool("get_task", { ref, retracted: true })).retracted).toEqual(both);
    expect((await http(`/api/issue?ref=${ref}`)).body.retracted).toEqual(both);
    expect((await cli("show", ref, "--retracted")).stdout).toMatch(/\nretracted comments:\n.*also wrong\n.*: misleading\n\nretracted documents:\n {2}notes@r3\n {4}retracted by agent-a .*: not needed\n/);
  }, 60_000);

  it("refuses all three with feature_off (exit 22) while the experiment is off, before anything else", async () => {
    labs(false);
    updateConfig(home, { humanName: "" });
    for (const args of [["--revert", "1", "--reason", "r"], ["--retract"], ["--restore", "--person"]]) {
      expect(await refused("doc", ref, "notes", ...args), args[0]).toMatchObject({ status: 22, code: "feature_off" });
    }
    // Reading, writing and the history are nobody's experiment.
    const file = join(home, "third.md");
    writeFileSync(file, "third");
    expect(await json("doc", ref, "notes", "--put", file)).toMatchObject({ revision: 3 });
  }, 60_000);
});

describe("MCP", () => {
  it("reverts and retracts the agent's own document, held to its own work", async () => {
    expect(await tool("revert_document", { ref, key: "notes", revision: 1, reason: "wrong text", base_revision: 2 })).toMatchObject({ key: "notes", revision: 3, instructions: true, revertedTo: 1 });
    expect(await tool("retract_document", { ref, key: "notes", reason: "not needed" })).toMatchObject({ key: "notes", revision: 4, restores: 3 });
    expect((await tool("get_task", { ref })).documents).toEqual([]);
    expect((await tool("get_task", { ref, retracted: true })).retracted).toMatchObject({ documents: [{ key: "notes", by: AGENT, reason: "not needed" }] });
    expect((await tool("list_document_revisions", { ref, key: "notes" })).revisions).toMatchObject([{ revision: 4, retracted: true }, { retracted: false }, { retracted: false }, { retracted: false }]);
    // Whatever name the call gives, it is an agent's: there is no person on these two.
    store((s) => s.putDocument(ref, "spec", "theirs", { author: "agent-b" }));
    expect(mcpEnvelope(await mcp.call("retract_document", { ws: WS, ref, key: "spec", reason: "r", actor: PERSON }))).toMatchObject({ code: "validation" });
  });

  it("restores only from a view, as the person on this machine", async () => {
    store((s) => s.retractDocument(ref, "notes", { reason: "not needed" }, AGENT));
    const { tools } = await mcp.client.listTools();
    const restore = tools.find((candidate) => candidate.name === "restore_document")!;
    expect(restore._meta).toEqual({ ui: { visibility: ["app"] } });
    expect(Object.keys(restore.inputSchema.properties ?? {})).not.toContain("actor");
    for (const name of ["revert_document", "retract_document"]) {
      const listed = tools.find((candidate) => candidate.name === name)!;
      expect(listed._meta?.ui, name).toBeUndefined();
      expect(listed.description, name).toMatch(/^Labs experiment "Retract mistaken output"/);
    }

    const card = await shown({ ref, retracted: true });
    expect(card.structuredContent.ticket.retracted).toMatchObject({ restore: true, documents: [{ key: "notes", revision: 3 }] });
    // The whole decision in text, for a host that draws no card.
    expect(card.content[0]!.text).toContain(`Retracted documents:\n  notes, by ${AGENT} at `);
    expect(card.content[0]!.text).toContain(`staple doc ${ref} <key> --restore --person`);
    expect((await shown({ ref })).structuredContent.ticket).not.toHaveProperty("retracted");

    updateConfig(home, { humanName: "" });
    expect(mcpEnvelope(await mcp.call("restore_document", { ws: WS, ref, key: "notes", view: "ticket_card" }))).toMatchObject({ code: "validation", message: expect.stringContaining("humanName") });
    updateConfig(home, { humanName: PERSON });
    expect(mcpEnvelope(await mcp.call("restore_document", { ws: WS, ref, key: "notes", view: "ticket_card", base_revision: 2 }))).toMatchObject({ code: "revision_conflict" });
    expect(await tool("restore_document", { ref, key: "notes", view: "ticket_card", base_revision: 3 })).toMatchObject({
      revision: 4,
      restoredFrom: 2,
      by: PERSON,
      via: "ticket_card",
      ticket: { identifier: ref, retracted: { documents: [] } },
    });
    const event = store((s) => s.listEvents(0, 10_000).filter((entry) => entry.kind === "retraction_restored").at(-1)!);
    expect(event).toMatchObject({ actor: PERSON, payload: { key: "notes", via: "ticket_card" } });
  });

  it("refuses all three with feature_off while the experiment is off, and the card offers no Restore", async () => {
    store((s) => s.retractDocument(ref, "notes", { reason: "r" }, AGENT));
    labs(false);
    for (const [name, args] of [
      ["revert_document", { revision: 1, reason: "r" }],
      ["retract_document", { reason: "r" }],
      ["restore_document", { view: "ticket_card" }],
    ] as const) {
      expect(mcpEnvelope(await mcp.call(name, { ws: WS, ref, key: "notes", ...args })), name).toMatchObject({ code: "feature_off", detail: { flag: "retraction", ws: WS } });
    }
    expect((await shown({ ref, retracted: true })).structuredContent.ticket).toMatchObject({ retracted: { restore: false, documents: [{ key: "notes" }] } });
  });
});

describe("the web UI's server", () => {
  it("reverts with a reason, retracts and restores, as the person on the page", async () => {
    expect((await http("/api/action", { ref, type: "doc_restore", key: "notes", revision: 1, baseRevision: 2, reason: "wrong text", actor: PERSON })).body).toMatchObject({ revision: 3, instructions: true, revertedTo: 1 });
    expect((await http("/api/action", { ref, type: "doc_retract", key: "notes", baseRevision: 3, reason: "not needed", actor: PERSON })).body).toEqual({ key: "notes", revision: 4, restores: 3 });
    const detail = await http(`/api/issue?ref=${ref}`);
    expect(detail.body.documents).toEqual([]);
    expect(detail.body.retracted).toMatchObject({ documents: [{ key: "notes", by: PERSON, reason: "not needed" }] });
    expect((await http(`/api/document?ref=${ref}&key=notes`)).status).toBe(404);
    expect((await http(`/api/document?ref=${ref}&key=notes&revision=1`)).body).toMatchObject({ body: "right", retracted: true });
    expect((await http("/api/action", { ref, type: "doc_unretract", key: "notes", baseRevision: 3, actor: PERSON })).status).toBe(409);
    expect((await http("/api/action", { ref, type: "doc_unretract", key: "notes", baseRevision: 4, actor: PERSON })).body).toMatchObject({ revision: 5, restoredFrom: 3 });
    expect((await http(`/api/issue?ref=${ref}`)).body).not.toHaveProperty("retracted");
    const event = store((s) => s.listEvents(0, 10_000).filter((entry) => entry.kind === "document_retracted").at(-1)!);
    expect(event).toMatchObject({ actor: PERSON, payload: { via: "ui" } });
  });

  it("keeps the plain restore while the experiment is off, and refuses the rest with feature_off", async () => {
    labs(false);
    for (const action of [
      { type: "doc_restore", revision: 1, reason: "r" },
      { type: "doc_retract", reason: "r" },
      { type: "doc_unretract" },
    ]) {
      expect((await http("/api/action", { ref, key: "notes", ...action })).body, action.type).toMatchObject({ code: "feature_off" });
    }
    expect((await http("/api/action", { ref, type: "doc_restore", key: "notes", revision: 1, baseRevision: 2 })).body).toEqual({ key: "notes", revision: 3, instructions: true });
  });

  it("refuses a revert or a retraction whose reason is blank, null or not text, and writes nothing", async () => {
    for (const reason of [" ", null, 7, { why: "x" }]) {
      for (const action of [{ type: "doc_restore", revision: 1 }, { type: "doc_retract" }]) {
        const { status, body } = await http("/api/action", { ref, key: "notes", reason, ...action });
        // Text that says nothing is the store's refusal; what is not text is a malformed request.
        const wanted = reason === null || typeof reason === "string" ? 409 : 400;
        expect([status, body.code], `${action.type} ${JSON.stringify(reason)}`).toEqual([wanted, "validation"]);
      }
    }
    store((s) => s.retractDocument(ref, "notes", { reason: "r" }, AGENT));
    expect(await http("/api/action", { ref, key: "notes", type: "doc_unretract", reason: 7 })).toMatchObject({ status: 400, body: { code: "validation" } });
    // A restore's reason is optional, and null is none.
    expect((await http("/api/action", { ref, key: "notes", type: "doc_unretract", reason: null })).body).toMatchObject({ revision: 4 });
    expect(store((s) => s.listDocumentRevisions(ref, "notes")).map((rev) => rev.changeSummary)).toEqual(["restore revision 2", "r", null, null]);
  });

  it("refuses a missing or malformed key as a bad request, not a server error", async () => {
    for (const key of [undefined, null, 7, " "]) {
      for (const action of [{ type: "doc_restore", revision: 1 }, { type: "doc_restore", revision: 1, reason: "r" }, { type: "doc_retract", reason: "r" }, { type: "doc_unretract" }]) {
        const { status, body } = await http("/api/action", { ref, key, ...action });
        expect([status, body.code], `${action.type} ${String(key)}`).toEqual([400, "validation"]);
      }
    }
  });
});
