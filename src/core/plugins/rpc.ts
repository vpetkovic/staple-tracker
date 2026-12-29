import type { Readable, Writable } from "node:stream";
import { StapleError } from "../types.js";
import type { Capability } from "./compatibility.js";
import { redactStream } from "./environment.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import {
  decodeLine, encodeLine, HOST_METHODS, pluginErrorCodes, pluginText, resultSchemas,
  type PluginErrorCode, type PluginMethod, type RpcParams, type RpcResult,
} from "./protocol.js";

export type HostHandlers = {
  [M in Capability]?: (params: RpcParams<M>, signal: AbortSignal) => Promise<RpcResult<M>> | RpcResult<M>;
};
export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  handlers?: HostHandlers;
}
interface Pending {
  method: PluginMethod;
  invocationId?: string;
  subscription?: string;
  handlers?: HostHandlers;
  lifetime: AbortController;
  finish(error?: StapleError, result?: unknown): void;
}

const maxPending = 32;
const maxBytes = limits.messageBytes;

/** One reader and one writer per child. Handler access lasts only for its invocation. */
export class RpcPeer {
  private readonly pending = new Map<number, Pending>();
  private readonly inbound = new Set<string | number>();
  private readonly line = Buffer.allocUnsafe(maxBytes);
  private used = 0;
  private next = 0;
  private blocked = false;
  private queue: Buffer[] = [];
  private queued = 0;
  private ended = false;
  lateReplies = 0;

  constructor(private readonly id: string, input: Readable, private readonly output: Writable,
    private readonly onClose: () => void, private readonly secrets: readonly string[] = []) {
    input.on("data", (data: Buffer) => this.read(data));
    input.once("end", () => this.close());
    input.on("error", () => this.close());
    output.on("error", () => this.close());
    output.on("drain", () => {
      this.blocked = false;
      while (!this.blocked && this.queue.length) {
        const data = this.queue.shift()!;
        this.queued -= data.length;
        this.send(data);
      }
    });
  }

  private error(reason: string, code: StapleError["code"] = "unavailable") {
    return new StapleError(code, "Plugin " + this.id + ": " + reason + ". Check staple plugins info " + this.id + " and retry.");
  }

  close(error = this.error("the process stopped")) {
    if (this.ended) return;
    this.ended = true;
    this.queue = [];
    for (const call of this.pending.values()) call.finish(error);
    this.onClose();
  }

  private send(data: Buffer): boolean {
    if (this.ended) return false;
    if (this.blocked) {
      if (this.queued + data.length > maxBytes || this.queue.length >= maxPending) return false;
      this.queue.push(data);
      this.queued += data.length;
    } else {
      try { this.blocked = !this.output.write(data); }
      catch { this.close(); return false; }
    }
    return true;
  }

  async request<M extends PluginMethod>(method: M, params: RpcParams<M>, options: RequestOptions = {}): Promise<RpcResult<M>> {
    const { signal, handlers } = options;
    const invocationId = "invocationId" in params ? params.invocationId : undefined;
    if (this.ended) throw this.error("the process stopped");
    if (signal?.aborted) throw this.error("the request was cancelled");
    if (this.pending.size >= maxPending) throw this.error("the plugin is busy");
    if (invocationId && [...this.pending.values()].some(p => p.invocationId === invocationId))
      throw this.error("duplicate invocation", "conflict");
    const subscription = method === "event.deliver" && "name" in params ? params.name : undefined;
    if (subscription && [...this.pending.values()].some(p => p.subscription === subscription))
      throw this.error("a delivery to this subscription is still pending", "conflict");
    const id = ++this.next;
    let bytes: Buffer;
    try { bytes = Buffer.from(encodeLine({ jsonrpc: "2.0", id, method, params })); }
    catch { throw this.error("invalid or oversized request", "validation"); }
    return new Promise((resolve, reject) => {
      const lifetime = new AbortController();
      const finish = (error?: StapleError, result?: unknown) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        lifetime.abort();
        if (error) reject(error);
        else resolve(result as RpcResult<M>);
      };
      const cancel = (reason: string) => {
        finish(this.error(reason));
        const queued = this.queue.indexOf(bytes);
        if (queued !== -1) {
          this.queue.splice(queued, 1);
          this.queued -= bytes.length;
          return;
        }
        if (!this.send(Buffer.from(encodeLine({ jsonrpc: "2.0", method: "$/cancel", params: { id } })))) this.close();
      };
      const abort = () => cancel("the request was cancelled");
      const timer = setTimeout(() => cancel("the request timed out"), Math.min(options.timeoutMs ?? limits.requestMs, limits.requestMs));
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, { method, invocationId, subscription, handlers, lifetime, finish });
      if (!this.send(bytes)) finish(this.error("the plugin is busy"));
    });
  }

  private read(data: Buffer) {
    try {
      for (let at = 0; at < data.length && !this.ended;) {
        const newline = data.indexOf(10, at);
        const end = newline < 0 ? data.length : newline + 1;
        if (this.used + end - at > maxBytes || (newline < 0 && this.used + end - at === maxBytes))
          return this.close(this.error("output exceeded 1 MiB", "payload_too_large"));
        this.used += data.copy(this.line, this.used, at, end);
        at = end;
        if (newline < 0) return;
        const message = decodeLine(this.line.subarray(0, this.used));
        this.used = 0;
        if ("method" in message) {
          const method = HOST_METHODS.find(m => m === message.method);
          if (!method || !("id" in message) || this.inbound.has(message.id))
            throw new Error();
          void this.handle(message.id, method, message.params as RpcParams<Capability>);
          continue;
        }
        const call = typeof message.id === "number" && this.pending.get(message.id);
        if (!call) { this.lateReplies++; continue; }
        if ("error" in message) {
          const { code, retryAfterSeconds } = message.error.data;
          const redact = redactStream(this.secrets);
          const reason = redact(Buffer.from(message.error.message)) + redact();
          call.finish(new StapleError(pluginErrorCodes[code], pluginText(this.id, reason), {
            pluginCode: code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
          }));
        } else {
          const result = resultSchemas[call.method].parse(message.result);
          call.finish(undefined, result);
        }
      }
    } catch { this.close(this.error("invalid protocol output", "protocol_unsupported")); }
  }

  private async handle(id: string | number, method: Capability, params: RpcParams<Capability>) {
    const call = [...this.pending.values()].find(p => p.invocationId === params.invocationId);
    const handler = call?.handlers?.[method];
    const fail = (code: PluginErrorCode, message: string = code) => encodeLine({
      jsonrpc: "2.0", id, error: { code: -32000, message: message.slice(0, limits.description), data: { code } },
    });
    if (this.inbound.size >= maxPending) {
      if (!this.send(Buffer.from(fail("rate_limited")))) this.close();
      return;
    }
    this.inbound.add(id);
    try {
      let line: string;
      if (!handler || !call) line = fail("method_not_available");
      else {
        let result: unknown, refused = true;
        try {
          // decodeLine has already paired this exact method with its parameter schema.
          result = await handler(params as never, call.lifetime.signal);
          refused = false;
          line = encodeLine({ jsonrpc: "2.0", id, result }, method);
        } catch (e) {
          const code = e instanceof StapleError ? e.code : "internal_error";
          // A refused request is the author's to correct, so it says why. A reply we cannot encode is ours.
          line = refused && code === "validation" ? fail("invalid_params", (e as StapleError).message)
            : fail(Object.hasOwn(pluginErrorCodes, code) ? code as PluginErrorCode : "internal_error");
        }
      }
      if (!this.send(Buffer.from(line))) this.close();
    } finally { this.inbound.delete(id); }
  }
}
