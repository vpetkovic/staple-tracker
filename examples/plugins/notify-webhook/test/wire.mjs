import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { session } from "../../sdk/wire.mjs";

const event = { name: "task.completed", title: "Fix search", identifier: "DEMO-1", key: "local:abc:task.completed" };
const config = { url: "HOOK_URL", token: "HOOK_TOKEN" };
const delivery = { invocationId: "one", name: "notify", event };

test("posts the completion with its delivery key and acknowledges only success", async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push([req.method, req.headers.authorization, req.headers["idempotency-key"], JSON.parse(body)]);
    if (requests.length === 1) res.writeHead(307, { Location: "/other" });
    res.end();
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const { send, read, initialize } = session(t, { HOOK_URL: "http://127.0.0.1:" + server.address().port, HOOK_TOKEN: "demo" });
  await initialize({ config });
  send(1, "event.deliver", delivery);
  assert.equal((await read()).error.data.code, "unavailable");
  send(2, "event.deliver", { ...delivery, invocationId: "two" });
  assert.equal((await read()).result, null);
  assert.deepEqual(requests, Array(2).fill(["POST", "Bearer demo", event.key, event]));
});

test("refuses plain HTTP off loopback without revealing credentials", async t => {
  const { send, read, initialize } = session(t, { HOOK_URL: "http://example.invalid/private", HOOK_TOKEN: "secret" });
  await initialize({ config });
  send(1, "event.deliver", delivery);
  const { error } = await read();
  assert.equal(error.data.code, "invalid_params");
  assert.doesNotMatch(JSON.stringify(error), /private|secret/);
});
