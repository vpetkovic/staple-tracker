import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Env } from "./env.js";
import { SyncError } from "./errors.js";
import { log } from "./log.js";
import { nodeRequestContext } from "./request-context.js";
import { serve } from "./service.js";

const hopHeaders = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

function connectionHeaders(connection: string | null | undefined) {
  const skip = new Set(hopHeaders);
  for (const name of connection?.split(",") ?? []) skip.add(name.trim().toLowerCase());
  return skip;
}

function incomingHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (name !== "host" && value !== undefined) {
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
  }
  return headers;
}

async function handle(req: IncomingMessage, env: Env, trustProxy: boolean): Promise<Response> {
  const target = req.url ?? "";
  if (!target.startsWith("/") || target.startsWith("//") || /[\\#]/.test(target)) {
    return new SyncError("validation", "Use a path beginning with a single slash.").toResponse();
  }
  try {
    decodeURIComponent(target);
  } catch {
    return new SyncError("validation", "The request path is not valid percent-encoding.").toResponse();
  }

  const headers = incomingHeaders(req);
  const context = nodeRequestContext({
    headers,
    remoteAddress: req.socket.remoteAddress,
    encrypted: "encrypted" in req.socket && req.socket.encrypted === true,
    trustProxy,
  });
  // Derive transport evidence before stripping headers named by Connection.
  // A client must not turn a forwarded request into a direct loopback request.
  for (const name of connectionHeaders(req.headers.connection)) {
    if (name) headers.delete(name);
  }
  // HEAD follows GET without allowing the join poll or fold to write on its behalf.
  const head = req.method === "HEAD";
  const method = head ? "GET" : req.method;
  const init: RequestInit & { duplex: "half" } = { method, headers, duplex: "half" };
  // Without either header HTTP says there is no body. The core tells that from an empty one.
  if (method !== "GET" && (req.headers["content-length"] ?? req.headers["transfer-encoding"]) !== undefined) {
    // The Web strategy counts chunks. Node's default high water mark counts bytes.
    init.body = Readable.toWeb(req, { strategy: { highWaterMark: 1 } });
  }
  const request = new Request("http://sync.internal" + target, init);
  return serve(request, { ...env, CONTEXT: context, READ_ONLY: head ? "1" : env.READ_ONLY });
}

async function respond(req: IncomingMessage, res: ServerResponse, response: Response) {
  const body = response.body;
  try {
    if (res.destroyed) return;
    // A refused upload can still have an unread, backpressured body.
    if (!req.complete) res.shouldKeepAlive = false;
    const skip = connectionHeaders(response.headers.get("connection"));
    res.statusCode = response.status;
    response.headers.forEach((value, name) => {
      if (!skip.has(name)) res.setHeader(name, value);
    });
    if (req.method === "HEAD" || !body) {
      res.end();
      return;
    }
    await pipeline(Readable.fromWeb(body), res);
  } finally {
    // A HEAD or a peer that hung up before we could pipe can still own an open file.
    if (body && !body.locked) await body.cancel();
  }
}

export function nodeHttpServer(env: Env, trustProxy: boolean) {
  const server = createServer({
    headersTimeout: 30_000,
    requestTimeout: 15 * 60_000,
    keepAliveTimeout: 5_000,
  }, (req, res) => {
    void handle(req, env, trustProxy)
      .then(response => respond(req, res, response))
      .catch(() => {
        if (res.destroyed) return;
        if (res.headersSent) res.destroy();
        else res.writeHead(400).end();
        log({ event: "http.error", status: 400 });
      });
  });
  return server;
}
