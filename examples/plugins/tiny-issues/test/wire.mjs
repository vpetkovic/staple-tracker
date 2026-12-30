import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../fixture.mjs";
import { session } from "../../sdk/wire.mjs";

test("reads a loopback service while keeping identity and links on the configured host", async t => {
  const server = await fixture(0);
  t.after(() => server.close());
  const { send, read, initialize } = session(t);
  await initialize({ scope: { type: "machine" } });
  const host = "bugs.example";
  const connection = { host, providerId: "example.tiny-issues/issues", config: { host, fixturePort: server.address().port } };
  send(1, "provider.health", connection);
  const health = (await read()).result;
  assert.deepEqual(health, { state: "ready", scopeId: "demo" });
  async function call(method, params = {}) {
    send(2, "provider." + method, { ...connection, scopeId: health.scopeId, ...params });
    const response = await read();
    assert.equal(response.error, undefined);
    return response.result;
  }
  const [project] = (await call("listContainers")).items;
  assert.equal(project.url, "https://bugs.example/projects/maps");
  assert.deepEqual(await call("readContainer", { kind: "project", id: "maps" }), project);
  const [item] = (await call("search", { containerId: "maps", text: "offline" })).items;
  assert.equal(item.url, "https://bugs.example/issues/MAP-1");
  assert.equal(item.ref.host, host);
  assert.equal(item.ref.containerId, "maps");
  for (const locator of [{ key: "MAP-1", containerId: "maps" }, { url: item.url }]) {
    assert.deepEqual((await call("resolve", { locator })).ref, item.ref);
  }
  assert.equal(await call("resolve", { locator: { key: "MAP-1", containerId: "elsewhere" } }), null);
  assert.equal((await call("read", { ref: item.ref })).title, item.title);
  send(3, "provider.read", { ...connection, scopeId: "other", ref: { ...item.ref, scopeId: "other" } });
  assert.equal((await read()).error.data.code, "forbidden");
});
