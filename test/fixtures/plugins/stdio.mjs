// Independent wire implementation. All behavior is selected by initialize.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const send = body => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
let config, scope, request;
const trace = entry => appendFileSync(config.trace, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const reader = createInterface({ input: process.stdin });
reader.on("close", () => {
  if (config) trace({ eof: true });
  process.exit(0);
});
reader.on("line", async line => {
  const { id, method, params, result, error } = JSON.parse(line);
  const answer = result => send({ id, result });
  if (method === "initialize") {
    config = params.config;
    scope = params.scope;
    trace({ method, version: params.version, host: params.host.name, grants: params.grants, scope });
    if (config.mode === "crash-start" || (config.mode === "three" && !existsSync(config.trace + ".ok"))) process.exit(3);
    if (config.mode === "never") return;
    if (config.mode === "slow") await delay(150);
    answer({ version: config.mode === "wrong" ? "2.0" : "1.0" });
    return;
  }
  if (!method) {
    trace({ callback: error?.data.code ?? "ok" });
    return send({ id: request, result: scope.type === "machine"
      ? { state: "ready", scopeId: error.data.code } : { output: result ?? error.data.code } });
  }
  trace({ method, id: id ?? params.id });
  if (method === "$/cancel") return;
  if (method === "event.deliver") { await delay(50); return answer(null); }
  if (method === "shutdown") {
    if (config.mode === "ignore") return;
    answer(null);
    trace({ clean: true });
    process.exit(0);
  }
  if (method === "provider.health" || params.name === "callback") {
    request = id;
    return send({ id: "callback", method: "state.get", params: { invocationId: params.invocationId ?? "fake" } });
  }
  if (params.name === "overflow")
    return process.stdout.write('{"jsonrpc":"2.0","id":' + id + ',"result":{"output":[' + "1e999,".repeat(170000) + '0]}}\n');
  if (params.name === "large-request" || params.name === "large-reply" || method === "provider.search") {
    // Just below the wire limit, with enough invalid entries to exhaust an eager validator.
    const items = Array(349000).fill({});
    if (params.name === "large-request")
      return send({ id: "nested", method: "task.list", params: { invocationId: params.invocationId, categories: items } });
    return answer({ items, nextCursor: null });
  }
  if (params.name === "crash") process.exit(4);
  if (params.name === "hang") return;
  if (params.name === "late") await delay(100);
  if (params.name === "noise") return process.stdout.write("not json\n");
  if (params.name === "flood") return process.stdout.write("x".repeat(2 * 1024 * 1024));
  if (params.name === "grandchild") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    trace({ child: child.pid });
    return answer({ output: child.pid });
  }
  if (params.name === "stderr") {
    for (let i = 0; i < 40; i++)
      if (!process.stderr.write("x".repeat(65536))) await once(process.stderr, "drain");
    const value = process.env.TEST_KEY;
    process.stderr.write("before " + value.slice(0, 4));
    await delay(20);
    process.stderr.write(value.slice(4) + " after\n");
  }
  if (params.name === "error")
    return send({ id, error: { code: -32000, message: "Denied\n\u202e " + process.env.TEST_KEY + " " + "x".repeat(2000), data: { code: "auth", retryAfterSeconds: 42 } } });
  if (params.name === "environment")
    return answer({ output: { names: Object.keys(process.env), supplied: Boolean(process.env.TEST_KEY) } });
  const output = { pid: process.pid, cwd: process.cwd(), exec: process.execPath, args: process.argv.slice(2) };
  answer({ output });
  if (params.name === "duplicate") answer({ output });
});
