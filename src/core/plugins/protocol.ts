import { z } from "zod/v4";
import { StapleError, STATUS_CATEGORIES, type StapleErrorCode } from "../types.js";
import { EXTERNAL_STATUS_CATEGORIES } from "../integrations/contracts.js";
import { HOST_METHODS, PROTOCOL_VERSION, type Capability } from "./compatibility.js";
import { fieldKeySchema, hostSchema, httpsUrlSchema } from "./config-schema.js";
import { publicEventSchema } from "./events.js";
import { contributionNameSchema, documentKeySchema, pluginIdSchema, providerIdSchema } from "./ids.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import { containerKindSchema, parsePluginJson } from "./manifest.js";

export { HOST_METHODS, PROTOCOL_VERSION };
export const PLUGIN_METHODS = [
  "initialize", "shutdown", "command.run", "event.deliver", "provider.health", "provider.listContainers",
  "provider.readContainer", "provider.search", "provider.resolve", "provider.read",
] as const;
export type PluginMethod = typeof PLUGIN_METHODS[number];
export type RpcMethod = PluginMethod | Capability;

export const pluginErrorCodes = {
  invalid_request: "validation", invalid_params: "validation", invalid_result: "validation",
  unsupported_version: "protocol_unsupported", method_not_found: "protocol_unsupported", method_not_available: "forbidden",
  grant_denied: "forbidden", invocation_expired: "forbidden", forbidden: "forbidden",
  not_found: "not_found", conflict: "conflict", revision_conflict: "revision_conflict",
  payload_too_large: "payload_too_large", auth: "auth", cursor_invalid: "cursor_invalid",
  rate_limited: "rate_limited", offline: "offline", unavailable: "unavailable",
  timeout: "unavailable", cancelled: "unavailable", internal_error: "unavailable",
} as const satisfies Record<string, StapleErrorCode>;
export type PluginErrorCode = keyof typeof pluginErrorCodes;

export function pluginText(pluginId: string, message: string): string {
  const clean = message.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, limits.description);
  return "Plugin " + pluginIdSchema.parse(pluginId) + ": " + clean;
}

const object = z.strictObject;
const id = z.string().min(1).max(limits.id).refine(s => s.trim() === s);
const text = z.string().max(limits.text);
const label = z.string().min(1).max(limits.label);
const body = z.string().max(limits.body);
const cursor = z.string().min(1).max(limits.cursor);
const revision = z.int().nonnegative();
const config = z.record(fieldKeySchema, z.union([text, z.number(), z.boolean()]))
  .refine(values => Object.keys(values).length <= limits.fields);
const grants = z.array(z.enum(HOST_METHODS)).max(HOST_METHODS.length).refine(a => new Set(a).size === a.length);
const initialize = object({
  version: z.literal(PROTOCOL_VERSION), host: object({ name: label, version: label }),
  scope: z.discriminatedUnion("type", [
    object({ type: z.literal("machine") }),
    object({ type: z.literal("workspace"), slug: id, prefix: id }),
  ]),
  config, grants,
}).refine(p => p.scope.type === "workspace" || !p.grants.length, "Machine sessions have no grants.");

const provider = { providerId: providerIdSchema, host: hostSchema, scopeId: id };
const ref = object({ ...provider, containerId: id, id, kind: z.enum(["issue", "pull_request"]) });
const resolved = { ref, key: id, url: httpsUrlSchema };
function matchesHost(url: string, host: string): boolean {
  try { return new URL(url).host === new URL("https://" + host).host; } catch { return false; }
}
function sameHost(item: { ref: { host: string }; url: string }): boolean {
  return matchesHost(item.url, item.ref.host);
}
const item = object({
  ...resolved, title: text, body: body.nullable(), fetchedAt: z.iso.datetime(),
  status: object({ id, name: label, category: z.enum(EXTERNAL_STATUS_CATEGORIES).optional() }).nullable(),
}).refine(sameHost, "Use the host in the item reference.");
const container = object({ id, name: text, url: httpsUrlSchema });
const identity = object({ login: id, organization: id.optional() });
const health = z.union([
  object({ state: z.literal("ready"), scopeId: id, identity: identity.nullish() }),
  object({
    state: z.enum(["missing_cli", "unsupported_version", "unauthenticated", "account_mismatch",
      "forbidden", "rate_limited", "offline", "unavailable"]),
    message: text, identity: identity.optional(), retryAfterSeconds: z.int().nonnegative().optional(),
  }),
]);
const page = <T extends z.ZodType>(entry: T) => object({
  items: z.array(entry).max(limits.page), nextCursor: cursor.nullable(),
});
const task = object({
  id, identifier: id, title: text, status: id, category: z.enum(STATUS_CATEGORIES), kind: id.refine(k => k !== "idea"),
});
const invocation = { invocationId: id };
const target = { ...invocation, ref: id };
const connection = { ...provider, config };
const json = z.json();
const fitsState = (v: z.infer<typeof json>) => Buffer.byteLength(JSON.stringify(v)) <= limits.stateBytes;
const state = json.refine(fitsState);

export const requestSchemas = {
  initialize,
  shutdown: object({}),
  "command.run": object({ ...invocation, name: contributionNameSchema, input: config }),
  "event.deliver": object({ ...invocation, name: contributionNameSchema, event: publicEventSchema }),
  // The provider names its own tenant: a new connection asks without one and keeps the answer.
  "provider.health": object({ ...connection, scopeId: id.optional() }),
  "provider.listContainers": object({ ...connection, cursor: cursor.optional() }),
  "provider.readContainer": object({ ...connection, id, kind: containerKindSchema }),
  "provider.search": object({ ...connection, text, containerId: id.optional(), cursor: cursor.optional() }),
  "provider.resolve": object({
    ...connection, locator: z.union([object({ url: httpsUrlSchema }), object({ key: id, containerId: id })]),
  }).refine(p => !("url" in p.locator) || matchesHost(p.locator.url, p.host)),
  "provider.read": object({ ...connection, ref }).refine(p => p.providerId === p.ref.providerId
    && p.scopeId === p.ref.scopeId && matchesHost("https://" + p.ref.host, p.host)),
  "task.read": object(target),
  "task.list": object({
    ...invocation, cursor: cursor.optional(), limit: z.int().min(1).max(limits.page).optional(),
    categories: z.array(z.enum(STATUS_CATEGORIES)).min(1).max(STATUS_CATEGORIES.length).optional(),
  }),
  "document.read": object({ ...target, key: documentKeySchema }),
  "comment.add": object({ ...target, body: body.min(1), idempotencyKey: text.min(1).optional() }),
  "document.put": object({ ...target, name: documentKeySchema, body, baseRevision: revision }),
  "state.get": object(invocation),
  "state.put": object({ ...invocation, value: state, baseRevision: revision }),
} satisfies Record<RpcMethod, z.ZodType>;

const written = object({ revision: z.int().positive() });
export const resultSchemas = {
  initialize: object({ version: z.literal(PROTOCOL_VERSION) }),
  shutdown: z.null(),
  "command.run": object({ output: json }),
  "event.deliver": z.null(),
  "provider.health": health,
  "provider.listContainers": page(container),
  "provider.readContainer": container.nullable(),
  "provider.search": page(item),
  "provider.resolve": object(resolved).refine(sameHost).nullable(),
  "provider.read": item,
  "task.read": task.extend({ description: body.nullable() }),
  "task.list": page(task),
  "document.read": object({ key: documentKeySchema, body, revision: z.int().positive() }),
  "comment.add": object({ commentId: id }),
  "document.put": written,
  "state.get": object({ revision, value: state }),
  "state.put": written,
} satisfies Record<RpcMethod, z.ZodType>;

export type RpcParams<M extends RpcMethod> = z.infer<typeof requestSchemas[M]>;
export type RpcResult<M extends RpcMethod> = z.infer<typeof resultSchemas[M]>;
const rpcId = z.union([id, z.int()]);
const jsonrpc = z.literal("2.0");
export const cancelSchema = object({ jsonrpc, method: z.literal("$/cancel"), params: object({ id: rpcId }) });
export const errorSchema = object({
  jsonrpc, id: rpcId.nullable(),
  error: object({
    code: z.int(), message: text, data: object({
      code: z.enum(Object.keys(pluginErrorCodes) as PluginErrorCode[]), retryAfterSeconds: z.int().nonnegative().optional(),
    }),
  }),
});
export const requestSchema = z.union([...PLUGIN_METHODS, ...HOST_METHODS].map(method =>
  object({ jsonrpc, id: rpcId, method: z.literal(method), params: requestSchemas[method] })));
export const resultSchema = object({ jsonrpc, id: rpcId, result: z.union(Object.values(resultSchemas)) });
export const messageSchema = z.union([requestSchema, resultSchema, errorSchema, cancelSchema]);
export type RpcMessage = z.infer<typeof messageSchema>;

// The published union describes either side of the protocol. On the wire,
// dispatch by method or pending id before validating any potentially large body.
const requestEnvelope = object({ jsonrpc, id: rpcId, method: z.enum([...PLUGIN_METHODS, ...HOST_METHODS]), params: z.unknown() });
const replyEnvelope = object({ jsonrpc, id: rpcId, result: z.unknown() });
const errorEnvelope = object({ jsonrpc, id: rpcId.nullable(), error: z.unknown() });
type PendingMethod = (id: string | number | null) => RpcMethod | undefined;

// JSON.parse already established the shape of arbitrary JSON. Check numeric
// overflow without constructing a recursive union error for every bad value.
function finiteJson(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(finiteJson);
  if (value && typeof value === "object") {
    for (const key in value) if (!finiteJson((value as Record<string, unknown>)[key])) return false;
  }
  return value !== undefined;
}
const wireJson = z.custom<z.infer<typeof json>>(finiteJson);
const wireState = wireJson.refine(fitsState);
const wireRequests = { ...requestSchemas, "state.put": requestSchemas["state.put"].extend({ value: wireState }) };
const wireResults = {
  ...resultSchemas,
  "command.run": resultSchemas["command.run"].extend({ output: wireJson }),
  "state.get": resultSchemas["state.get"].extend({ value: wireState }),
};

// Zod checks array lengths after visiting every element. Bound collections
// before that traversal, including the two flat configuration dictionaries.
function checkCollections(body: unknown) {
  if (!body || typeof body !== "object") return;
  const { items, categories, grants, input, config } = body as Record<string, unknown>;
  if ((Array.isArray(items) && items.length > limits.page)
    || (Array.isArray(categories) && categories.length > STATUS_CATEGORIES.length)
    || (Array.isArray(grants) && grants.length > HOST_METHODS.length)) throw new Error();
  for (const fields of [input, config]) {
    if (fields && typeof fields === "object" && (Array.isArray(fields) || Object.keys(fields).length > limits.fields))
      throw new Error();
  }
}

function validateMessage(data: unknown, expected?: RpcMethod | PendingMethod): RpcMessage | null {
  if (!data || typeof data !== "object") throw new Error();
  if ("method" in data) {
    if (typeof expected === "string") throw new Error();
    if (data.method === "$/cancel") return cancelSchema.parse(data);
    const { method, params } = requestEnvelope.parse(data);
    checkCollections(params);
    wireRequests[method].parse(params);
  } else {
    const envelope = "error" in data ? errorEnvelope.parse(data) : replyEnvelope.parse(data);
    const method = typeof expected === "function" ? expected(envelope.id) : expected;
    if (typeof expected === "function" && !method) return null;
    if ("error" in envelope) return errorSchema.parse(data);
    checkCollections(envelope.result);
    // Only standalone protocol fixtures lack a pending request.
    if (method) wireResults[method].parse(envelope.result);
    else if (!Object.values(wireResults).some(schema => schema.safeParse(envelope.result).success)) throw new Error();
  }
  return data as RpcMessage;
}

export function decodeLine(input: string | Uint8Array, expectedMethod?: RpcMethod): RpcMessage;
export function decodeLine(input: string | Uint8Array, expectedMethod: PendingMethod): RpcMessage | null;
export function decodeLine(input: string | Uint8Array, expectedMethod?: RpcMethod | PendingMethod): RpcMessage | null {
  const size = typeof input === "string" ? Buffer.byteLength(input) : input.byteLength;
  if (size > limits.messageBytes) throw new StapleError("payload_too_large", "Keep each plugin line within 1 MiB.");
  try {
    const line = typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input);
    const data = line.replace(/\r?\n$/, "");
    if (!/[\r\n]/.test(data)) return validateMessage(parsePluginJson(data), expectedMethod);
  } catch { /* Never include raw input in diagnostics. */ }
  throw new StapleError("validation", "Send one valid JSON-RPC 2.0 plugin message per line.");
}

export function encodeLine(message: unknown, expectedMethod?: RpcMethod): string {
  let line: string;
  try {
    line = JSON.stringify(message, (_, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error();
      return value;
    }) + "\n";
  } catch { throw new StapleError("validation", "Use JSON values in plugin messages."); }
  decodeLine(line, expectedMethod);
  return line;
}
