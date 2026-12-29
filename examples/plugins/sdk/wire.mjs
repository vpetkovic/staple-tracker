// A small test host. It knows only the wire format and runs the release file.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

export function session(t, env = {}) {
  const child = spawn(process.execPath, ["dist/main.mjs"], { env, stdio: ["pipe", "pipe", "inherit"], timeout: 5000 });
  const exited = once(child, "exit");
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  function send(id, method, params) {
    const message = typeof id === "object" ? id : { id, method, params };
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  async function read() {
    const line = await lines.next();
    assert.ok(!line.done, "Plugin exited before responding");
    return JSON.parse(line.value);
  }
  async function initialize(options = {}) {
    send("init", "initialize", {
      version: "1.0", host: { name: "test", version: "1" },
      scope: { type: "workspace", slug: "demo", prefix: "DEMO" },
      config: {}, grants: [], ...options,
    });
    assert.deepEqual(await read(), { jsonrpc: "2.0", id: "init", result: { version: "1.0" } });
  }
  return { child, exited, send, read, initialize };
}
