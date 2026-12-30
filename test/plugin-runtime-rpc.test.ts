import { PassThrough, Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import { RpcPeer } from "../src/core/plugins/rpc.js";
import { StapleError } from "../src/core/types.js";
import { PLUGIN_LIMITS } from "../src/core/plugins/limits.js";

const command = { name: "run", input: {}, invocationId: "a" };
const reply = (id: number, output: string) => JSON.stringify({ jsonrpc: "2.0", id, result: { output } }) + "\n";
function setup(block = false) {
  const input = new PassThrough();
  const sent: string[] = [];
  const output = new Writable({ highWaterMark: block ? 1 : undefined, write(data, _, cb) { sent.push(data.toString()); if (!block) cb(); } });
  const closed = vi.fn();
  const peer = new RpcPeer("demo.tools", input, output, closed);
  return { peer, input, sent, closed };
}

it("matches fragmented and batched replies by id and counts duplicate and unknown replies", async () => {
  const { peer, input, sent } = setup();
  const first = peer.request("command.run", command);
  const second = peer.request("command.run", { ...command, invocationId: "b" });
  await vi.waitFor(() => expect(sent.length).toBe(2));
  const [a, b] = sent.map(line => JSON.parse(line).id);
  const data = Buffer.from(reply(b, "雪") + reply(a, "first") + reply(b, "again") + reply(999, "unknown"));
  const split = data.indexOf("雪") + 1;
  input.write(data.subarray(0, split));
  input.write(data.subarray(split));
  expect(await Promise.all([first, second])).toEqual([{ output: "first" }, { output: "雪" }]);
  expect(peer.lateReplies).toBe(2);
});
it("cancels once on abort or timeout and ignores late replies", async () => {
  const { peer, input, sent } = setup();
  const ctrl = new AbortController();
  const first = peer.request("command.run", command, { signal: ctrl.signal });
  ctrl.abort();
  await expect(first).rejects.toThrow(/demo.tools.*cancel/i);
  await expect(peer.request("command.run", command, { timeoutMs: 10 })).rejects.toThrow(/timed out/);
  await vi.waitFor(() => expect(sent.length).toBe(4));
  for (const i of [0, 2]) {
    const id = JSON.parse(sent[i]!).id;
    expect(JSON.parse(sent[i + 1]!)).toMatchObject({ method: "$/cancel", params: { id } });
    input.write(reply(id, "late"));
  }
  expect(peer.lateReplies).toBe(2);
});
it.each(["bad\n", reply(1, "bad").replace('{"output":"bad"}', 'null'), "x".repeat(PLUGIN_LIMITS.messageBytes)])(
  "ends the peer on malformed, mismatched or unterminated oversized output %#", async data => {
    const { peer, input, closed } = setup();
    const call = peer.request("command.run", command);
    input.write(data);
    await expect(call).rejects.toThrow(/demo.tools/);
    expect(closed).toHaveBeenCalledOnce();
  });
it.each([false, true])("bounds pending calls and the outgoing queue under backpressure (large=%s)", async large => {
  const { peer, sent } = setup(true);
  const calls = Array.from({ length: large ? 10 : 40 }, (_, i) => peer.request("command.run", {
    ...command, invocationId: String(i), input: large ? Object.fromEntries(Array.from({ length: 50 }, (_, n) => ["key" + n, "x".repeat(4000)])) : {},
  }).catch(e => e.message));
  expect(await calls.at(-1)).toMatch(/busy/);
  expect(sent).toHaveLength(1);
  peer.close();
  await Promise.all(calls);
});
it("refuses host calls on a machine session with a typed method_not_available response", async () => {
  const { input, sent } = setup();
  input.write(JSON.stringify({ jsonrpc: "2.0", id: "a", method: "task.list", params: { invocationId: "none" } }) + "\n");
  await vi.waitFor(() => expect(JSON.parse(sent[0]!)).toMatchObject({ id: "a", error: { data: { code: "method_not_available" } } }));
});
it("never sends a cancelled request that was still queued behind a blocked write", async () => {
  const input = new PassThrough();
  const output = new PassThrough({ highWaterMark: 1 });
  const peer = new RpcPeer("demo.tools", input, output, () => {});
  const first = peer.request("command.run", command).catch(() => {});
  const ctrl = new AbortController();
  const second = peer.request("command.run", { ...command, invocationId: "b" }, { signal: ctrl.signal });
  ctrl.abort();
  await expect(second).rejects.toThrow(/cancelled/);
  const sent: string[] = [];
  output.on("data", line => sent.push(line.toString()));
  await new Promise(resolve => setImmediate(resolve));
  peer.close();
  await first;
  expect(sent).toHaveLength(1);
});
it("tells the plugin which kind of refusal it met, and why when it can correct the request", async () => {
  const { peer, input, sent } = setup();
  const thrown = [new StapleError("validation", "Supply a short document suffix."), new StapleError("forbidden", "Private detail."), new Error("Private detail.")];
  const call = peer.request("command.run", command, { handlers: { "state.get": () => { throw thrown.shift()!; } } });
  const replies = () => sent.slice(1).map(line => JSON.parse(line).error);
  for (const id of ["a", "b", "c"]) input.write(JSON.stringify({ jsonrpc: "2.0", id, method: "state.get", params: { invocationId: "a" } }) + "\n");
  await vi.waitFor(() => expect(replies()).toHaveLength(3));
  expect(replies().map(e => [e.data.code, e.message])).toEqual([
    ["invalid_params", "Supply a short document suffix."], ["forbidden", "forbidden"], ["internal_error", "internal_error"],
  ]);
  peer.close();
  await expect(call).rejects.toThrow();
});

it("rate limits excess parallel host calls and accepts retries on the same invocation", async () => {
  const { input, peer, sent, closed } = setup();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const read = vi.fn(async () => {
    await gate;
    return { id: "id", identifier: "DEMO-1", title: "Task", status: "todo", category: "ready" as const,
      kind: "task", description: null };
  });
  const commandResult = peer.request("command.run", command, { handlers: { "task.read": read } }).catch(e => e);
  const request = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "task.read",
    params: { invocationId: command.invocationId, ref: "DEMO-1" } }) + "\n";
  input.write(Array.from({ length: 50 }, (_, i) => request(i)).join(""));
  expect(read).toHaveBeenCalledTimes(32);
  release();
  expect(closed).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(sent).toHaveLength(51));
  const responses = sent.slice(1).map(line => JSON.parse(line));
  for (let id = 0; id < 50; id++) {
    expect(responses.find(r => r.id === id)).toMatchObject(id < 32
      ? { result: { title: "Task" } } : { error: { data: { code: "rate_limited" } } });
  }
  input.write(request(32));
  await vi.waitFor(() => expect(sent).toHaveLength(52));
  expect(JSON.parse(sent.at(-1)!)).toMatchObject({ id: 32, result: { title: "Task" } });
  input.write(reply(1, "finished"));
  expect(await commandResult).toEqual({ output: "finished" });
});

it("ignores unknown ids before validating the reply body", async () => {
  const { input, peer, closed } = setup();
  const pending = peer.request("command.run", command);
  input.write('{"jsonrpc":"2.0","id":999,"result":{"not":"a result"}}\n' +
    '{"jsonrpc":"2.0","id":998,"error":{}}\n' + reply(1, "ok"));
  expect(await pending).toEqual({ output: "ok" });
  expect(peer.lateReplies).toBe(2);
  expect(closed).not.toHaveBeenCalled();
});
