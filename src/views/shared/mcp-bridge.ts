/**
 * Minimal, zero-dependency MCP Apps JSON-RPC 2.0 postMessage bridge.
 *
 * Implements the guest-frame side of the MCP Apps protocol (`2026-01-26`) over
 * `window.parent.postMessage`, replacing the runtime import of `@modelcontextprotocol/ext-apps`
 * (`App`, `@modelcontextprotocol/sdk`, `zod`, `zod-to-json-schema`) that previously made up
 * ~98% of every inline single-file view HTML.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type McpUiTheme = "light" | "dark";
export type McpUiStyles = Record<string, string | undefined>;
export type McpUiAppCapabilities = Record<string, unknown>;

export interface McpUiHostCapabilities {
  openLinks?: Record<string, unknown>;
  serverTools?: { listChanged?: boolean };
  serverResources?: { listChanged?: boolean };
  message?: Record<string, unknown>;
  logging?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpUiHostContext {
  theme?: McpUiTheme;
  styles?: {
    variables?: McpUiStyles;
    css?: { fonts?: string };
  };
  displayMode?: "inline" | "fullscreen" | "pip";
  availableDisplayModes?: Array<"inline" | "fullscreen" | "pip">;
  containerDimensions?: {
    width?: number;
    maxWidth?: number;
    height?: number;
    maxHeight?: number;
  };
  locale?: string;
  timeZone?: string;
  userAgent?: string;
  platform?: "web" | "desktop" | "mobile";
  [key: string]: unknown;
}

export interface McpUiInitializeResult {
  protocolVersion: string;
  hostInfo: { name: string; version: string };
  hostCapabilities: McpUiHostCapabilities;
  hostContext: McpUiHostContext;
  [key: string]: unknown;
}

export interface McpUiMessageResult {
  isError?: boolean;
  [key: string]: unknown;
}

export interface McpUiOpenLinkResult {
  isError?: boolean;
  [key: string]: unknown;
}

export const LATEST_PROTOCOL_VERSION = "2026-01-26";
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

export interface MessagePostTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface MessageEventSourceLike {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

export interface McpAppBridgeOptions {
  /** Report content height/width changes via `ui/notifications/size-changed`. Default `true`. */
  autoResize?: boolean;
  /** Default timeout for host requests in milliseconds. Default `60000`. */
  requestTimeoutMs?: number;
  /** Target to post messages to. Defaults to `window.parent`. */
  target?: MessagePostTarget;
  /** Expected `MessageEvent.source` to accept messages from. Defaults to `target`. */
  source?: unknown;
  /** Window/target to listen for `message` events on. Defaults to `window`. */
  listenTarget?: MessageEventSourceLike;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  timeoutMs: number;
  resetTimeoutOnProgress: boolean;
}

class RpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isRequestId(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

/** Set the root `data-theme` attribute and CSS `color-scheme` property. */
export function applyDocumentTheme(theme: McpUiTheme): void {
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = theme;
}

/** Apply host CSS custom properties to `root` (defaults to `document.documentElement`). */
export function applyHostStyleVariables(styles: McpUiStyles, root: HTMLElement = document.documentElement): void {
  for (const [key, value] of Object.entries(styles)) {
    if (value !== undefined) root.style.setProperty(key, value);
  }
}

/** Inject host font CSS (`@font-face` / `@import`) once into `<head>`. */
export function applyHostFonts(fontCss: string): void {
  if (document.getElementById("__mcp-host-fonts")) return;
  const style = document.createElement("style");
  style.id = "__mcp-host-fonts";
  style.textContent = fontCss;
  document.head.appendChild(style);
}

/**
 * Guest-side MCP Apps JSON-RPC 2.0 bridge over `postMessage`.
 *
 * Wire-compatible with `@modelcontextprotocol/ext-apps`'s `AppBridge` / `PostMessageTransport`.
 */
export class McpAppBridge {
  private readonly appInfo: { name: string; version: string };
  private readonly capabilities: McpUiAppCapabilities;
  private readonly autoResize: boolean;
  private readonly requestTimeoutMs: number;
  private readonly target: MessagePostTarget;
  private readonly source: unknown;
  private readonly listenTarget: MessageEventSourceLike;

  private connected = false;
  private nextId = 1;
  private readonly pending = new Map<string | number, PendingRequest>();
  private stopResize: (() => void) | undefined;

  private hostCapabilities: McpUiHostCapabilities | undefined;
  private hostInfo: { name: string; version: string } | undefined;
  private hostContext: McpUiHostContext | undefined;

  ontoolinput?: (params: { arguments?: Record<string, unknown> }) => void;
  ontoolinputpartial?: (params: { arguments?: Record<string, unknown> }) => void;
  ontoolresult?: (params: CallToolResult) => void;
  ontoolcancelled?: (params: { reason?: string }) => void;
  onhostcontextchanged?: (params: McpUiHostContext) => void;
  onteardown?: (params: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;

  private readonly onMessage = (event: MessageEvent): void => {
    if (this.source !== undefined && event.source !== this.source) return;
    const data = event.data;
    if (!isObject(data) || data.jsonrpc !== "2.0") return;

    const hasMethod = typeof data.method === "string";
    const hasId = isRequestId(data.id);

    if (!hasMethod && hasId && ("result" in data || "error" in data)) {
      this.handleResponse(data.id as string | number, data);
      return;
    }
    if (hasMethod && hasId) {
      this.handleRequest(data.id as string | number, data.method as string, isObject(data.params) ? data.params : {});
      return;
    }
    if (hasMethod && !hasId) {
      this.handleNotification(data.method as string, isObject(data.params) ? data.params : undefined);
    }
  };

  constructor(
    appInfo: { name: string; version: string },
    capabilities: McpUiAppCapabilities = {},
    options: McpAppBridgeOptions = {},
  ) {
    this.appInfo = appInfo;
    this.capabilities = capabilities;
    this.autoResize = options.autoResize ?? true;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.target = options.target ?? window.parent;
    this.source = "source" in options ? options.source : this.target;
    this.listenTarget = options.listenTarget ?? window;
  }

  getHostCapabilities(): McpUiHostCapabilities | undefined {
    return this.hostCapabilities;
  }

  getHostVersion(): { name: string; version: string } | undefined {
    return this.hostInfo;
  }

  getHostContext(): McpUiHostContext | undefined {
    return this.hostContext;
  }

  /** Perform the `ui/initialize` handshake, send `ui/notifications/initialized`, and start auto-resize. */
  async connect(): Promise<McpUiInitializeResult> {
    if (this.connected) {
      throw new Error("App is already connected. Call close() before connecting again.");
    }
    this.connected = true;
    this.listenTarget.addEventListener("message", this.onMessage);
    try {
      const result = await this.request<McpUiInitializeResult>("ui/initialize", {
        appCapabilities: this.capabilities,
        appInfo: this.appInfo,
        protocolVersion: LATEST_PROTOCOL_VERSION,
      });
      if (!isObject(result)) {
        throw new Error(`Server sent invalid initialize result: ${String(result)}`);
      }
      this.hostCapabilities = result.hostCapabilities;
      this.hostInfo = result.hostInfo;
      this.hostContext = result.hostContext;
      this.notify("ui/notifications/initialized");
      if (this.autoResize) {
        this.stopResize = this.setupSizeChangedNotifications();
      }
      return result;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  /** Disconnect listeners, stop resize observation, and reject any in-flight requests. */
  close(): void {
    if (!this.connected) return;
    this.connected = false;
    this.listenTarget.removeEventListener("message", this.onMessage);
    this.stopResize?.();
    this.stopResize = undefined;
    const closedError = new Error("Connection closed");
    const inflight = [...this.pending.values()];
    this.pending.clear();
    for (const entry of inflight) {
      clearTimeout(entry.timeoutId);
      entry.reject(closedError);
    }
  }

  callServerTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<CallToolResult> {
    return this.request<CallToolResult>("tools/call", params, { resetTimeoutOnProgress: true });
  }

  sendMessage(params: { role: "user"; content: Array<{ type: "text"; text: string }> }): Promise<McpUiMessageResult> {
    return this.request<McpUiMessageResult>("ui/message", params);
  }

  openLink(params: { url: string }): Promise<McpUiOpenLinkResult> {
    return this.request<McpUiOpenLinkResult>("ui/open-link", params);
  }

  sendSizeChanged(params: { width?: number; height?: number }): void {
    this.notify("ui/notifications/size-changed", params);
  }

  /** Observe document size changes and report distinct `{ width, height }` updates to the host. */
  setupSizeChangedNotifications(): () => void {
    let scheduled = false;
    let lastWidth = 0;
    let lastHeight = 0;
    const report = (): void => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (!this.connected) return;
        const root = document.documentElement;
        const prevHeight = root.style.height;
        root.style.height = "max-content";
        const height = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = prevHeight;
        const width = Math.ceil(window.innerWidth);
        if (width !== lastWidth || height !== lastHeight) {
          lastWidth = width;
          lastHeight = height;
          this.sendSizeChanged({ width, height });
        }
      });
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
    return () => observer.disconnect();
  }

  private post(message: Record<string, unknown>): void {
    this.target.postMessage(message, "*");
  }

  private notify(method: string, params?: Record<string, unknown>): void {
    this.post(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  }

  private request<T>(
    method: string,
    params: Record<string, unknown>,
    options: { timeoutMs?: number; resetTimeoutOnProgress?: boolean } = {},
  ): Promise<T> {
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    const resetTimeoutOnProgress = options.resetTimeoutOnProgress ?? false;
    const wireParams = resetTimeoutOnProgress
      ? { ...params, _meta: { ...(isObject(params._meta) ? params._meta : {}), progressToken: id } }
      : params;

    return new Promise<T>((resolve, reject) => {
      const onTimeout = (): void => {
        if (!this.pending.delete(id)) return;
        try {
          this.notify("notifications/cancelled", { requestId: id, reason: "Request timed out" });
        } catch {
          // Ignore post errors while timing out.
        }
        reject(new Error("Request timed out"));
      };
      const entry: PendingRequest = {
        resolve: resolve as (value: unknown) => void,
        reject,
        timeoutId: setTimeout(onTimeout, timeoutMs),
        timeoutMs,
        resetTimeoutOnProgress,
      };
      this.pending.set(id, entry);
      try {
        this.post({ jsonrpc: "2.0", id, method, params: wireParams });
      } catch (error) {
        clearTimeout(entry.timeoutId);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleResponse(id: string | number, message: Record<string, unknown>): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timeoutId);
    if ("error" in message && isObject(message.error)) {
      const code = typeof message.error.code === "number" ? message.error.code : INTERNAL_ERROR;
      const text = typeof message.error.message === "string" ? message.error.message : "RPC error";
      entry.reject(new RpcError(code, text, message.error.data));
      return;
    }
    entry.resolve(message.result);
  }

  private handleRequest(id: string | number, method: string, params: Record<string, unknown>): void {
    const sendResult = (result: Record<string, unknown>): void => {
      this.post({ jsonrpc: "2.0", id, result });
    };
    const sendError = (code: number, message: string): void => {
      this.post({ jsonrpc: "2.0", id, error: { code, message } });
    };

    if (method === "ping") {
      sendResult({});
      return;
    }
    if (method === "ui/resource-teardown") {
      Promise.resolve()
        .then(() => (this.onteardown ? this.onteardown(params) : {}))
        .then(
          (result) => sendResult(isObject(result) ? result : {}),
          (error: unknown) => sendError(INTERNAL_ERROR, error instanceof Error ? error.message : String(error)),
        );
      return;
    }
    sendError(METHOD_NOT_FOUND, "Method not found");
  }

  private handleNotification(method: string, params: Record<string, unknown> | undefined): void {
    switch (method) {
      case "ui/notifications/tool-input":
        this.ontoolinput?.((params ?? {}) as { arguments?: Record<string, unknown> });
        break;
      case "ui/notifications/tool-input-partial":
        this.ontoolinputpartial?.((params ?? {}) as { arguments?: Record<string, unknown> });
        break;
      case "ui/notifications/tool-result":
        if (params) this.ontoolresult?.(params as unknown as CallToolResult);
        break;
      case "ui/notifications/tool-cancelled":
        this.ontoolcancelled?.((params ?? {}) as { reason?: string });
        break;
      case "ui/notifications/host-context-changed":
        if (params) {
          const patch = params as McpUiHostContext;
          this.hostContext = { ...this.hostContext, ...patch };
          this.onhostcontextchanged?.(patch);
        }
        break;
      case "notifications/progress": {
        const token = params?.progressToken;
        if (!isRequestId(token)) break;
        const entry = this.pending.get(token);
        if (!entry || !entry.resetTimeoutOnProgress) break;
        clearTimeout(entry.timeoutId);
        entry.timeoutId = setTimeout(() => {
          if (!this.pending.delete(token)) return;
          try {
            this.notify("notifications/cancelled", { requestId: token, reason: "Request timed out" });
          } catch {
            // Ignore post errors while timing out.
          }
          entry.reject(new Error("Request timed out"));
        }, entry.timeoutMs);
        break;
      }
      default:
        break;
    }
  }
}
