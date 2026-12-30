/**
 * Regression tests for memoized MCP `tools/list` schema serialization and
 * pre-serialized stdio wire output (`src/mcp-tools-cache.ts`).
 */
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { enableListToolsCache } from "../src/mcp-tools-cache.js";

type RequestHandler = (request: { method: string; params?: Record<string, unknown> }, extra: Record<string, unknown>) => Promise<{ tools: Array<{ name: string; [k: string]: unknown }> }>;

function listToolsHandler(server: McpServer): RequestHandler {
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, RequestHandler> })._requestHandlers;
  const handler = handlers.get("tools/list");
  if (!handler) throw new Error("tools/list handler not registered");
  return handler;
}

function registerSampleTools(server: McpServer) {
  const first = server.registerTool(
    "sample_read",
    {
      description: "Read sample items",
      inputSchema: { query: z.string().optional(), limit: z.number().int().positive().optional() },
      outputSchema: { items: z.array(z.object({ id: z.string(), title: z.string() })) },
      annotations: { title: "Read sample", readOnlyHint: true },
    },
    () => ({ content: [{ type: "text", text: "ok" }], structuredContent: { items: [] } }),
  );
  const second = server.registerTool(
    "sample_write",
    {
      description: "Write a sample item",
      inputSchema: { title: z.string().min(1) },
      annotations: { title: "Write sample", readOnlyHint: false },
    },
    () => ({ content: [{ type: "text", text: "ok" }] }),
  );
  return { first, second };
}

describe("MCP tools/list caching", () => {
  it("returns byte-identical tool schemas to an uncached McpServer and reuses the cached object", async () => {
    const uncached = new McpServer({ name: "uncached", version: "1.0.0" });
    registerSampleTools(uncached);

    const cached = new McpServer({ name: "cached", version: "1.0.0" });
    enableListToolsCache(cached);
    registerSampleTools(cached);

    const expected = await listToolsHandler(uncached)({ method: "tools/list", params: {} }, {});
    const first = await listToolsHandler(cached)({ method: "tools/list", params: {} }, {});
    const second = await listToolsHandler(cached)({ method: "tools/list", params: {} }, {});

    expect(first).toEqual(expected);
    expect(second).toBe(first);
  });

  it("invalidates automatically when tools are added, disabled, enabled, updated, or removed", async () => {
    const server = new McpServer({ name: "cached-dynamic", version: "1.0.0" });
    enableListToolsCache(server);
    const { first, second } = registerSampleTools(server);

    const call = () => listToolsHandler(server)({ method: "tools/list", params: {} }, {});
    const initial = await call();
    expect(initial.tools.map((t) => t.name)).toEqual(["sample_read", "sample_write"]);

    // Disable invalidates cache
    second.disable();
    const afterDisable = await call();
    expect(afterDisable).not.toBe(initial);
    expect(afterDisable.tools.map((t) => t.name)).toEqual(["sample_read"]);

    // Re-enable invalidates cache
    second.enable();
    const afterEnable = await call();
    expect(afterEnable.tools.map((t) => t.name)).toEqual(["sample_read", "sample_write"]);

    // Update invalidates cache
    first.update({ description: "Updated description" });
    const afterUpdate = await call();
    expect(afterUpdate.tools.find((t) => t.name === "sample_read")?.description).toBe("Updated description");

    // Registering a new tool invalidates cache
    server.registerTool(
      "sample_third",
      { description: "Third tool", inputSchema: {} },
      () => ({ content: [{ type: "text", text: "ok" }] }),
    );
    const afterAdd = await call();
    expect(afterAdd.tools.map((t) => t.name)).toEqual(["sample_read", "sample_write", "sample_third"]);

    // Remove invalidates cache
    first.remove();
    const afterRemove = await call();
    expect(afterRemove.tools.map((t) => t.name)).toEqual(["sample_write", "sample_third"]);
  });

  it("produces byte-identical stdio JSON-RPC payloads when attached to a StdioServerTransport", async () => {
    const server = new McpServer({ name: "stdio-cache", version: "1.0.0" });
    const cache = enableListToolsCache(server);
    registerSampleTools(server);

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const chunks: string[] = [];
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => chunks.push(chunk));

    const transport = new StdioServerTransport(stdin, stdout);
    cache.attachStdioTransport(transport, stdout);

    const result = await listToolsHandler(server)({ method: "tools/list", params: {} }, {});
    const msg1 = { result, jsonrpc: "2.0" as const, id: 1 };
    const msg2 = { result, jsonrpc: "2.0" as const, id: "req-2" };
    await transport.send(msg1 as never);
    await transport.send(msg2 as never);

    const lines = chunks.join("").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(JSON.stringify(msg1));
    expect(lines[1]).toBe(JSON.stringify(msg2));
  });
});
