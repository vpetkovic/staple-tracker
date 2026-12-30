import { expect, it } from "vitest";
import { decodeLine, encodeLine, pluginErrorCodes, requestSchemas, resultSchemas, pluginText } from "../src/core/plugins/protocol.js";
import { StapleError } from "../src/core/types.js";

const call = { jsonrpc: "2.0", id: 1, method: "command.run", params: { name: "list", invocationId: "run", input: {} } };
const reply = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, result });
it("frames one UTF-8 object and bounds bytes before JSON parsing in both directions", () => {
  expect(encodeLine(call)).toBe(JSON.stringify(call) + "\n");
  expect(decodeLine(Buffer.from(encodeLine(call)))).toEqual(call);
  const huge = "é".repeat(524289);
  for (const input of [huge, new Uint8Array(1048577)]) expect(() => decodeLine(input)).toThrow(/MiB/);
  expect(() => encodeLine({ jsonrpc: "2.0", id: 1, result: { output: huge } })).toThrow(/MiB/);
  for (const bad of ["{}", "bad", "[]", JSON.stringify(call) + "\n\n", JSON.stringify(call) + "\n{}", new Uint8Array([255]),
    reply({ output: JSON.parse('{"__proto__":1}') }), reply({ output: JSON.parse("[".repeat(99) + "]".repeat(99)) }),
    reply({ output: null }).replace('"id":', '"id":4,"id":')]) expect(() => decodeLine(bad)).toThrow(StapleError);
});
it("checks method, id, result correlation, cancel and invocation binding", () => {
  const cancel = { jsonrpc: "2.0", method: "$/cancel", params: { id: 1 } };
  expect(decodeLine(encodeLine(cancel))).toEqual(cancel);
  for (const invalid of [{ ...cancel, id: 1 }, { ...call, method: "claim" }, { ...call, id: null },
    { ...call, method: "state.get", params: {} }, { ...call, result: null }, { ...call, jsonrpc: "1.0" }])
    expect(() => encodeLine(invalid)).toThrow(StapleError);
  expect(decodeLine(reply({ version: "1.0" }), "initialize")).toHaveProperty("result");
  expect(() => decodeLine(reply({ version: "1.0" }), "command.run")).toThrow();
  expect(() => decodeLine(reply({ version: "2.0" }), "initialize")).toThrow();
  for (const name of ["task.read", "task.list", "document.read", "comment.add", "document.put", "state.get", "state.put"] as const)
    expect(requestSchemas[name].safeParse({}).success).toBe(false);
  const put = { invocationId: "abc", ref: "DEMO-1", name: "memo", body: "hello", baseRevision: 0 };
  expect(requestSchemas["document.put"].parse(put)).toEqual(put);
  for (const patch of [{ instructions: true }, { baseRevision: undefined }, { baseRevision: -1 }])
    expect(requestSchemas["document.put"].safeParse({ ...put, ...patch }).success).toBe(false);
  expect(requestSchemas["state.put"].safeParse({ invocationId: "abc", value: {} }).success).toBe(false);
});
it("keeps provider identity, HTTPS and pages strict, with membership only in ref.containerId", () => {
  const ref = { providerId: "demo.tools/cards", host: "example.org", scopeId: "team", containerId: "box", id: "one", kind: "issue" };
  const item = { ref, key: "B-1", url: "https://example.org/b/1", title: "Test", body: null,
    status: { id: "open", name: "Open" }, fetchedAt: "2026-01-01T00:00:00Z" };
  expect(resultSchemas["provider.read"].parse(item)).toEqual(item);
  for (const patch of [{ ref: { ...ref, containerId: undefined } }, { ref: { ...ref, boardId: "b" } },
    { ref: { ...ref, providerId: "github" } }, { projectId: "p" }, { spaceId: "s" }, { listIds: [] }, { boardId: "b" },
    { url: "http://example.org" }, { url: "https://user@example.org" }, { url: "https://wrong.example" }])
    expect(resultSchemas["provider.read"].safeParse({ ...item, ...patch }).success).toBe(false);
  expect(resultSchemas["provider.search"].parse({ items: [item], nextCursor: null }).items).toEqual([item]);
  expect(resultSchemas["provider.search"].safeParse({ items: Array(101).fill(item), nextCursor: null }).success).toBe(false);
  expect(resultSchemas["provider.readContainer"].safeParse({ id: "box", name: "Box", url: "http://example.org" }).success).toBe(false);
  expect(resultSchemas["provider.health"].safeParse({ state: "rate_limited", message: "Wait", retryAfterSeconds: 2 }).success).toBe(true);
});
it("requires stable error data and bounds attributed plugin text", () => {
  const error = { code: -32000, message: "Denied", data: { code: "grant_denied" } };
  const response = { jsonrpc: "2.0", id: "a", error };
  expect(decodeLine(encodeLine(response))).toEqual(response);
  expect(pluginErrorCodes.grant_denied).toBe("forbidden");
  for (const data of [undefined, { code: "invented" }]) expect(() => encodeLine({ ...response, error: { ...error, data } })).toThrow();
  const text = pluginText("demo.tools", "\x1b[31m\n\u202e" + "z".repeat(8000));
  expect(text).toContain("demo.tools");
  expect(text).not.toMatch(/[\x00-\x1f\u202e]/);
  expect(text.length).toBeLessThan(2000);
});
it("rejects mismatched connection scope and resource hosts before provider dispatch", () => {
  const connection = { providerId: "acme.tools/cards", host: "cards.example", scopeId: "team" };
  const ref = { ...connection, id: "card", containerId: "board", kind: "issue" };
  const params = { ...connection, config: {}, ref };
  expect(requestSchemas["provider.read"].parse(params)).toEqual(params);
  for (const patch of [{ scopeId: "other" }, { providerId: "acme.other/cards" }, { host: "other.example" }])
    expect(requestSchemas["provider.read"].safeParse({ ...params, ref: { ...ref, ...patch } }).success).toBe(false);
  const locator = { url: "https://other.example/card" };
  expect(requestSchemas["provider.resolve"].safeParse({ ...connection, config: {}, locator }).success).toBe(false);
});
it("rejects machine grants and non-JSON numbers without changing them to null", () => {
  const params = { version: "1.0", host: { name: "Staple", version: "1" }, scope: { type: "machine" }, config: {}, grants: ["task.read"] };
  expect(requestSchemas.initialize.safeParse(params).success).toBe(false);
  expect(() => encodeLine({ jsonrpc: "2.0", id: 1, result: { output: NaN } })).toThrow();
});
it("lets a new connection learn its tenant from the first health check", () => {
  const connection = { providerId: "acme.tools/cards", host: "cards.example", config: {} };
  expect(requestSchemas["provider.health"].safeParse(connection).success).toBe(true);
  expect(requestSchemas["provider.search"].safeParse({ ...connection, text: "" }).success).toBe(false);
  expect(resultSchemas["provider.health"].safeParse({ state: "ready" }).success).toBe(false);
  expect(resultSchemas["provider.health"].parse({ state: "ready", scopeId: "team" })).toEqual({ state: "ready", scopeId: "team" });
});

it("refuses number overflow inside arbitrary JSON without losing method correlation", () => {
  const output = '{"jsonrpc":"2.0","id":1,"result":{"output":[{"n":1e999}]}}';
  const state = '{"jsonrpc":"2.0","id":1,"method":"state.put","params":{"invocationId":"a","baseRevision":0,"value":[1e999]}}';
  expect(() => decodeLine(output, "command.run")).toThrow(StapleError);
  expect(() => decodeLine(state)).toThrow(StapleError);
  expect(() => decodeLine('{"jsonrpc":"2.0","id":1,"result":{}}', "command.run")).toThrow(StapleError);
});
