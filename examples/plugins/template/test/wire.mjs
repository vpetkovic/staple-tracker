import assert from "node:assert/strict";
import { test } from "node:test";
import { session } from "../../sdk/wire.mjs";

const command = invocationId => ({ invocationId, name: "draft", input: {} });

test("draft reads finished tasks and correlates concurrent calls", async t => {
  const { send, read, initialize } = session(t);
  await initialize({ grants: ["task.list"] });
  send(1, "command.run", command("first"));
  send(2, "command.run", command("second"));
  const a = await read(), b = await read();
  assert.deepEqual(a, { jsonrpc: "2.0", id: a.id, method: "task.list",
    params: { invocationId: "first", categories: ["done"], limit: 20 } });
  assert.equal(b.params.invocationId, "second");
  assert.notEqual(a.id, b.id);
  send({ id: b.id, result: { items: [{ title: "Fix search" }], nextCursor: null } });
  assert.deepEqual(await read(), { jsonrpc: "2.0", id: 2, result: { output: "Release notes\n- Fix search" } });
  send({ id: a.id, error: { code: -32000, message: "Slow down", data: { code: "rate_limited", retryAfterSeconds: 2 } } });
  assert.deepEqual((await read()).error.data, { code: "rate_limited", retryAfterSeconds: 2 });
  send(3, "shutdown", {});
  assert.deepEqual(await read(), { jsonrpc: "2.0", id: 3, result: null });
});

test("rejects an unsupported version and a missing grant", async t => {
  const { send, read, initialize } = session(t);
  send(1, "initialize", { version: "2.0" });
  assert.equal((await read()).error.data.code, "unsupported_version");
  await initialize();
  send(2, "command.run", command("first"));
  assert.equal((await read()).error.data.code, "grant_denied");
});

test("cancellation discards late replies and EOF stops pending work", async t => {
  const { send, read, initialize, child, exited } = session(t);
  await initialize({ grants: ["task.list"] });
  send(1, "command.run", command("first"));
  const a = await read();
  send({ method: "$/cancel", params: { id: 1 } });
  send({ id: a.id, result: { items: [] } });
  send(2, "command.run", command("second"));
  assert.equal((await read()).params.invocationId, "second");
  child.stdin.end();
  assert.equal((await exited)[0], 0);
});
