/// <reference lib="dom" />
/**
 * Unit tests for the zero-dependency MCP Apps JSON-RPC 2.0 postMessage bridge
 * (`src/views/shared/mcp-bridge.ts`): handshake, notifications, requests, timeouts,
 * teardown, ping, source filtering, and host theme/style/font helpers.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LATEST_PROTOCOL_VERSION,
  McpAppBridge,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type MessageEventSourceLike,
  type MessagePostTarget,
} from "../src/views/shared/mcp-bridge.js";

function createHarness(options: { requestTimeoutMs?: number } = {}) {
  const sent: Array<{ message: Record<string, unknown>; origin: string }> = [];
  const listeners = new Set<(event: MessageEvent) => void>();

  const target: MessagePostTarget = {
    postMessage(message, origin) {
      sent.push({ message: message as Record<string, unknown>, origin });
    },
  };
  const listenTarget: MessageEventSourceLike = {
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };

  const deliver = (data: unknown, source: unknown = target): void => {
    const event = { data, source } as MessageEvent;
    for (const listener of [...listeners]) listener(event);
  };

  const bridge = new McpAppBridge(
    { name: "staple-test", version: "1" },
    {},
    {
      autoResize: false,
      target,
      source: target,
      listenTarget,
      ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    },
  );

  const handshake = async (override: Record<string, unknown> = {}) => {
    const connecting = bridge.connect();
    expect(sent).toHaveLength(1);
    const initReq = sent[0]!.message;
    expect(initReq).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/initialize",
      params: {
        appCapabilities: {},
        appInfo: { name: "staple-test", version: "1" },
        protocolVersion: LATEST_PROTOCOL_VERSION,
      },
    });
    expect(sent[0]!.origin).toBe("*");

    deliver({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        hostInfo: { name: "test-host", version: "2.0.0" },
        hostCapabilities: { serverTools: {}, openLinks: {}, message: { text: {} } },
        hostContext: {
          theme: "light",
          locale: "en-US",
          timeZone: "UTC",
          containerDimensions: { width: 360, maxHeight: 2000 },
          styles: { variables: { "--color-background-primary": "#ffffff" } },
        },
        ...override,
      },
    });
    const result = await connecting;
    expect(sent).toHaveLength(2);
    expect(sent[1]!.message).toEqual({
      jsonrpc: "2.0",
      method: "ui/notifications/initialized",
    });
    return result;
  };

  return { bridge, sent, listeners, target, deliver, handshake };
}

describe("McpAppBridge wire protocol", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("performs ui/initialize handshake, stores host metadata, and sends ui/notifications/initialized", async () => {
    const { bridge, handshake } = createHarness();
    expect(bridge.getHostVersion()).toBeUndefined();
    expect(bridge.getHostCapabilities()).toBeUndefined();
    expect(bridge.getHostContext()).toBeUndefined();

    await handshake();

    expect(bridge.getHostVersion()).toEqual({ name: "test-host", version: "2.0.0" });
    expect(bridge.getHostCapabilities()).toEqual({ serverTools: {}, openLinks: {}, message: { text: {} } });
    expect(bridge.getHostContext()).toMatchObject({ theme: "light", locale: "en-US", timeZone: "UTC" });
    bridge.close();
  });

  it("cleans up listeners and rejects connect() when ui/initialize returns an RPC error", async () => {
    const { bridge, listeners, deliver } = createHarness();
    const connecting = bridge.connect();
    expect(listeners.size).toBe(1);

    deliver({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "Host refused initialize" },
    });

    await expect(connecting).rejects.toThrow("Host refused initialize");
    expect(listeners.size).toBe(0);
  });

  it("ignores messages from unknown sources and non-JSON-RPC payloads", async () => {
    const { bridge, deliver, handshake } = createHarness();
    const onToolResult = vi.fn();
    bridge.ontoolresult = onToolResult;
    await handshake();

    // Unknown window source
    deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [] } }, { other: true });
    // Non-JSON-RPC payload
    deliver({ type: "extension-ping" });
    deliver(null);
    deliver("raw-string");

    expect(onToolResult).not.toHaveBeenCalled();
    bridge.close();
  });

  it("sends tools/call, ui/message, ui/open-link, and ui/notifications/size-changed with exact JSON-RPC shapes", async () => {
    const { bridge, sent, deliver, handshake } = createHarness();
    await handshake();

    // tools/call
    const toolPromise = bridge.callServerTool({ name: "show_ticket", arguments: { id: "STA-1" } });
    const toolMsg = sent[2]!.message;
    expect(toolMsg).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "show_ticket", arguments: { id: "STA-1" }, _meta: { progressToken: 2 } },
    });
    deliver({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "STA-1 ok" }], structuredContent: { ok: true } },
    });
    await expect(toolPromise).resolves.toEqual({
      content: [{ type: "text", text: "STA-1 ok" }],
      structuredContent: { ok: true },
    });

    // ui/message
    const msgPromise = bridge.sendMessage({ role: "user", content: [{ type: "text", text: "Work STA-1" }] });
    expect(sent[3]!.message).toEqual({
      jsonrpc: "2.0",
      id: 3,
      method: "ui/message",
      params: { role: "user", content: [{ type: "text", text: "Work STA-1" }] },
    });
    deliver({ jsonrpc: "2.0", id: 3, result: {} });
    await expect(msgPromise).resolves.toEqual({});

    // ui/open-link
    const linkPromise = bridge.openLink({ url: "http://127.0.0.1:4312/?issue=STA-1" });
    expect(sent[4]!.message).toEqual({
      jsonrpc: "2.0",
      id: 4,
      method: "ui/open-link",
      params: { url: "http://127.0.0.1:4312/?issue=STA-1" },
    });
    deliver({ jsonrpc: "2.0", id: 4, result: { isError: true } });
    await expect(linkPromise).resolves.toEqual({ isError: true });

    // ui/notifications/size-changed
    bridge.sendSizeChanged({ width: 360, height: 420 });
    expect(sent[5]!.message).toEqual({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { width: 360, height: 420 },
    });

    bridge.close();
  });

  it("dispatches tool-input, tool-result, tool-cancelled, and merges host-context-changed", async () => {
    const { bridge, deliver, handshake } = createHarness();
    const receivedInputs: unknown[] = [];
    const receivedResults: unknown[] = [];
    const receivedCancelled: unknown[] = [];
    const receivedContexts: unknown[] = [];

    bridge.ontoolinput = (params) => receivedInputs.push(params);
    bridge.ontoolresult = (params) => receivedResults.push(params);
    bridge.ontoolcancelled = (params) => receivedCancelled.push(params);
    bridge.onhostcontextchanged = (params) => receivedContexts.push(params);

    await handshake();

    deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { ws: "demo" } } });
    deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { content: [{ type: "text", text: "done" }] },
    });
    deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: { reason: "user action" } });
    deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: "dark", styles: { variables: { "--color-background-primary": "#0b0b0c" } } },
    });

    expect(receivedInputs).toEqual([{ arguments: { ws: "demo" } }]);
    expect(receivedResults).toEqual([{ content: [{ type: "text", text: "done" }] }]);
    expect(receivedCancelled).toEqual([{ reason: "user action" }]);
    expect(receivedContexts).toEqual([
      { theme: "dark", styles: { variables: { "--color-background-primary": "#0b0b0c" } } },
    ]);
    // Partial host-context update preserves untouched fields from initialize
    expect(bridge.getHostContext()).toMatchObject({
      theme: "dark",
      locale: "en-US",
      timeZone: "UTC",
      containerDimensions: { width: 360, maxHeight: 2000 },
    });

    bridge.close();
  });

  it("handles ui/resource-teardown, ping, and unknown incoming requests", async () => {
    const { bridge, sent, deliver, handshake } = createHarness();
    const teardownSpy = vi.fn(() => ({}));
    bridge.onteardown = teardownSpy;
    await handshake();

    // ping
    deliver({ jsonrpc: "2.0", id: "p-1", method: "ping", params: {} });
    expect(sent.at(-1)!.message).toEqual({ jsonrpc: "2.0", id: "p-1", result: {} });

    // ui/resource-teardown
    deliver({ jsonrpc: "2.0", id: 99, method: "ui/resource-teardown", params: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(teardownSpy).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)!.message).toEqual({ jsonrpc: "2.0", id: 99, result: {} });

    // unknown method -> -32601 Method not found
    deliver({ jsonrpc: "2.0", id: 100, method: "ui/unknown-method", params: {} });
    expect(sent.at(-1)!.message).toEqual({
      jsonrpc: "2.0",
      id: 100,
      error: { code: -32601, message: "Method not found" },
    });

    bridge.close();
  });

  it("times out unanswered requests with notifications/cancelled, and resets timeout on progress", async () => {
    vi.useFakeTimers();
    const { bridge, sent, deliver, handshake } = createHarness({ requestTimeoutMs: 500 });
    await handshake();

    // Progress notification extends a tools/call timeout
    const slowCall = bridge.callServerTool({ name: "show_queue", arguments: {} });
    await vi.advanceTimersByTimeAsync(400);
    deliver({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 2, progress: 1, total: 2 } });
    await vi.advanceTimersByTimeAsync(400);
    deliver({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "finished" }] } });
    await expect(slowCall).resolves.toEqual({ content: [{ type: "text", text: "finished" }] });

    // Unanswered request times out and notifies host of cancellation
    const hung = bridge.openLink({ url: "https://example.com" });
    const rejected = expect(hung).rejects.toThrow("Request timed out");
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
    expect(sent.at(-1)!.message).toEqual({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 3, reason: "Request timed out" },
    });

    bridge.close();
  });

  it("rejects in-flight requests when closed", async () => {
    const { bridge, handshake } = createHarness();
    await handshake();
    const pending = bridge.openLink({ url: "https://example.com" });
    bridge.close();
    await expect(pending).rejects.toThrow("Connection closed");
  });
});

describe("host theme, style variable, and font helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("applies document theme, CSS variables, and injects host fonts once", () => {
    const attrs = new Map<string, string>();
    const props = new Map<string, string>();
    const headChildren: Array<{ id: string; textContent: string | null }> = [];
    const rootStyle = {
      colorScheme: "",
      setProperty(k: string, v: string) {
        props.set(k, v);
      },
    };
    const docEl = {
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      style: rootStyle,
    };
    const fakeDocument = {
      documentElement: docEl,
      head: {
        appendChild(node: { id: string; textContent: string | null }) {
          headChildren.push(node);
          return node;
        },
      },
      getElementById(id: string) {
        return headChildren.find((n) => n.id === id) ?? null;
      },
      createElement(_tag: string) {
        return { id: "", textContent: null as string | null };
      },
    };
    vi.stubGlobal("document", fakeDocument);

    applyDocumentTheme("dark");
    expect(attrs.get("data-theme")).toBe("dark");
    expect(rootStyle.colorScheme).toBe("dark");

    applyHostStyleVariables({ "--color-background-primary": "#111", "--color-text-primary": undefined });
    expect(props.get("--color-background-primary")).toBe("#111");
    expect(props.has("--color-text-primary")).toBe(false);

    applyHostFonts("@font-face { font-family: HostSans; }");
    applyHostFonts("@font-face { font-family: Duplicate; }");
    expect(headChildren).toHaveLength(1);
    expect(headChildren[0]).toEqual({
      id: "__mcp-host-fonts",
      textContent: "@font-face { font-family: HostSans; }",
    });
  });
});
