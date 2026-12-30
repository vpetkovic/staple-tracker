// Optional Staple protocol 1.0 helper. Copy this file or bundle it with your plugin.
import { createInterface } from "node:readline";

type Id = number | string;
type Fields = Record<string, string | boolean | number>;
type Capability = "task.read" | "task.list" | "document.read" | "state.get"
  | "comment.add" | "document.put" | "state.put";
type ErrorCode = "invalid_request" | "invalid_params" | "invalid_result" | "unsupported_version"
  | "method_not_found" | "method_not_available" | "grant_denied" | "invocation_expired" | "forbidden"
  | "not_found" | "conflict" | "revision_conflict" | "payload_too_large" | "auth" | "cursor_invalid"
  | "rate_limited" | "offline" | "unavailable" | "timeout" | "cancelled" | "internal_error";

export class PluginError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

type Session = {
  version: string;
  scope: { type: "machine" } | { type: "workspace"; slug: string; prefix: string };
  grants: Capability[];
  config: Fields;
};
type Provider = { providerId: string; host: string; scopeId: string; config: Fields };
type Requests = {
  "command.run": { invocationId: string; name: string; input: Fields };
  "event.deliver": { invocationId: string; name: string; event: { name: string; key: string; [key: string]: unknown } };
  "provider.health": Omit<Provider, "scopeId"> & { scopeId?: string };
  "provider.listContainers": Provider & { cursor?: string };
  "provider.readContainer": Provider & { kind: string; id: string };
  "provider.search": Provider & { text: string; containerId?: string; cursor?: string };
  "provider.resolve": Provider & { locator: { url: string } | { key: string; containerId: string } };
  "provider.read": Provider & { ref: Omit<Provider, "config"> & { id: string; kind: string; containerId: string } };
};
export interface Context extends Session {
  signal: AbortSignal;
  call(method: Capability, params?: Record<string, unknown>): Promise<unknown>;
}
export type Handlers = {
  [M in keyof Requests]?: (params: Requests[M], context: Context) => unknown;
};

type Request = { id: Id; method: keyof Requests; params: Requests[keyof Requests] };
type Reply = {
  id: Id; result?: unknown;
  error?: { message: string; data: { code: ErrorCode; retryAfterSeconds?: number } };
};
type Message = Request | Reply | { method: "initialize"; params: Session; id: Id }
  | { method: "$/cancel"; params: { id: Id } } | { method: "shutdown"; id: Id };

export function serve(handlers: Handlers): void {
  const lines = createInterface({ input: process.stdin });
  const active = new Map<Id, AbortController>();
  const pending = new Map<Id, {
    owner: AbortController;
    resolve(value: unknown): void;
    reject(error: PluginError): void;
  }>();
  // Staple refuses more than 32 host calls at once, so later ones wait here for a reply.
  const waiting: { id: Id; message: object }[] = [];
  const inFlight = new Set<Id>();
  let sequence = 0;
  let session: Session | undefined;
  let stopping = false;

  function send(message: object, flushed?: () => void) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n", flushed);
  }

  function sendWaiting() {
    while (inFlight.size < 32 && waiting.length) {
      const { id, message } = waiting.shift()!;
      if (!pending.has(id)) continue; // Its invocation ended first.
      inFlight.add(id);
      send(message);
    }
  }

  function fail(id: Id | null, reason: unknown) {
    // Only deliberate plugin errors are safe for the host to display.
    const error = reason instanceof PluginError ? reason : new PluginError("internal_error", "Plugin request failed.");
    send({ id, error: { code: -32000, message: error.message,
      data: { code: error.code, retryAfterSeconds: error.retryAfterSeconds } } });
  }

  function finish(id: Id) {
    const owner = active.get(id);
    if (!owner) return;
    active.delete(id);
    owner.abort();
    for (const [key, call] of pending) {
      if (call.owner !== owner) continue;
      pending.delete(key);
      call.reject(new PluginError("invocation_expired", "Invocation ended."));
    }
  }

  async function dispatch({ id, method, params }: Request, current: Session) {
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
    if (!handler) return fail(id, new PluginError("method_not_found", "Unknown method."));
    const controller = new AbortController();
    const { signal } = controller;
    active.set(id, controller);

    async function call(method: Capability, args = {}) {
      if (signal.aborted) throw new PluginError("invocation_expired", "Invocation ended.");
      if (current.scope.type !== "workspace" || !("invocationId" in params))
        throw new PluginError("method_not_available", "Providers cannot call the host.");
      if (!current.grants.includes(method)) throw new PluginError("grant_denied", "Missing grant for " + method);
      const key = "call-" + ++sequence;
      return new Promise((resolve, reject) => {
        pending.set(key, { owner: controller, resolve, reject });
        waiting.push({ id: key, message: { id: key, method, params: { ...args, invocationId: params.invocationId } } });
        sendWaiting();
      });
    }

    try {
      // Staple validates the method-specific params before sending the request.
      const result = await (handler as (params: Request["params"], context: Context) => unknown)(
        params, { ...current, signal, call });
      if (!signal.aborted) send({ id, result: result ?? null });
    } catch (error) {
      if (!signal.aborted) fail(id, error);
    } finally {
      finish(id);
    }
  }

  function receive(message: Message) {
    if (!("method" in message)) {
      const { id, error, result } = message;
      inFlight.delete(id);
      sendWaiting();
      const call = pending.get(id);
      if (!call) return; // Late reply to a cancelled invocation.
      pending.delete(id);
      if (error) call.reject(new PluginError(error.data.code, error.message, error.data.retryAfterSeconds));
      else call.resolve(result);
      return;
    }
    if (message.method === "$/cancel") return finish(message.params.id);
    const { id, method } = message;
    if (method === "shutdown") {
      stopping = true;
      for (const key of active.keys()) finish(key);
      return send({ id, result: null }, () => process.exit(0));
    }
    if (method === "initialize") {
      if (session) return fail(id, new PluginError("invalid_request", "Already initialized."));
      if (message.params.version !== "1.0") return fail(id, new PluginError("unsupported_version", "Use API 1.0."));
      session = message.params;
      return send({ id, result: { version: "1.0" } });
    }
    if (!session || active.has(id)) return fail(id, new PluginError("invalid_request", "Check session and request ID."));
    void dispatch(message, session);
  }

  lines.on("line", line => {
    if (stopping) return;
    try { receive(JSON.parse(line)); }
    catch { fail(null, new PluginError("invalid_request", "Invalid protocol line.")); }
  });
  lines.on("close", () => {
    if (stopping) return;
    for (const key of active.keys()) finish(key);
    process.exit(0); // The host is gone. Even an open socket must not keep us alive.
  });
}
