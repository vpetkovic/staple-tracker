import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export interface ListToolsCacheHandle {
  /** Force the next `tools/list` call to recompute from registered Zod schemas. */
  invalidate: () => void;
  /**
   * Wrap a stdio transport's `send()` so repeat `tools/list` responses reuse the
   * pre-serialized JSON payload instead of re-running `JSON.stringify` over ~1 MB
   * of schema objects on every request.
   */
  attachStdioTransport: (transport: StdioServerTransport, stdout?: NodeJS.WritableStream) => void;
}

/**
 * Memoize MCP `tools/list` schema serialization on a `McpServer`.
 *
 * `@modelcontextprotocol/sdk`'s default `tools/list` handler runs `zod-to-json-schema`
 * over every registered tool's input and output schemas from scratch on every request
 * (~30-55 ms for 137 tools). Wrapping the public `setRequestHandler` hook before the
 * first tool is registered lets us cache the exact SDK response and invalidate it
 * whenever `sendToolListChanged()` fires (register/update/enable/disable/remove).
 */
export function enableListToolsCache(mcpServer: McpServer): ListToolsCacheHandle {
  let cachedPromise: Promise<unknown> | null = null;
  let cachedResult: unknown = null;
  let cachedPrefixBuf: Buffer | null = null;

  const invalidate = (): void => {
    cachedPromise = null;
    cachedResult = null;
    cachedPrefixBuf = null;
  };

  // Every mutation to the tool registry (registerTool, tool, enable, disable, update, remove)
  // notifies via sendToolListChanged(). Clearing here keeps the cache coherent automatically.
  const origSendToolListChanged = mcpServer.sendToolListChanged.bind(mcpServer);
  mcpServer.sendToolListChanged = () => {
    invalidate();
    return origSendToolListChanged();
  };

  const lowLevel = mcpServer.server;
  const origSetRequestHandler = lowLevel.setRequestHandler.bind(lowLevel);
  lowLevel.setRequestHandler = ((schema: unknown, handler: (req: unknown, extra: unknown) => unknown) => {
    if (schema === ListToolsRequestSchema) {
      const wrapped = (req: unknown, extra: unknown) => {
        if (cachedPromise === null) {
          const pending = Promise.resolve(handler(req, extra)).then(
            (result) => {
              if (cachedPromise === pending) {
                cachedResult = result;
                cachedPrefixBuf = null;
              }
              return result;
            },
            (error) => {
              if (cachedPromise === pending) invalidate();
              throw error;
            },
          );
          cachedPromise = pending;
        }
        return cachedPromise;
      };
      return origSetRequestHandler(schema as typeof ListToolsRequestSchema, wrapped as never);
    }
    return origSetRequestHandler(schema as never, handler as never);
  }) as typeof lowLevel.setRequestHandler;

  const attachStdioTransport = (
    transport: StdioServerTransport,
    stdout: NodeJS.WritableStream = process.stdout,
  ): void => {
    const origSend = transport.send.bind(transport);
    transport.send = (message) => {
      if (
        cachedResult !== null &&
        message !== null &&
        typeof message === "object" &&
        "result" in message &&
        message.result === cachedResult &&
        "jsonrpc" in message &&
        message.jsonrpc === "2.0" &&
        "id" in message &&
        message.id !== undefined &&
        Object.keys(message).length === 3
      ) {
        if (cachedPrefixBuf === null) {
          cachedPrefixBuf = Buffer.from(`{"result":${JSON.stringify(cachedResult)},"jsonrpc":"2.0","id":`, "utf8");
        }
        const suffixBuf = Buffer.from(`${JSON.stringify(message.id)}}\n`, "utf8");
        const wire = Buffer.concat([cachedPrefixBuf, suffixBuf]);
        return new Promise<void>((resolve) => {
          if (stdout.write(wire)) resolve();
          else stdout.once("drain", resolve);
        });
      }
      return origSend(message);
    };
  };

  return { invalidate, attachStdioTransport };
}
