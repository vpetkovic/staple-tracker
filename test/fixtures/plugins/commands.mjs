// Independent stdio peer. The trace records lifecycle only, never input.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

let trace;
const send = fields => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...fields }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error } = JSON.parse(line);
  if (method === "initialize") trace = params.config.trace;
  appendFileSync(trace, (method ?? "callback") + " " + process.pid + "\n");
  if (method === "initialize") send({ id, result: { version: "1.0" } });
  else if (method === "shutdown") { send({ id, result: null }); break; }
  else if (method === "$/cancel") continue;
  else if (!method) send({ id, result: { output: result ?? error.data.code } });
  else if (params.name === "load" || params.name === "save") send({
    id, method: params.name === "load" ? "state.get" : "state.put",
    params: { invocationId: params.invocationId, ...params.input },
  });
  else if (params.name === "checkout") send({ id, method: "document.put", params: {
    invocationId: params.invocationId, ref: params.input.ref, name: "note", baseRevision: 0, body: "Example",
  } });
  else if (params.name === "wait") continue;
  else if (params.name === "error") send({ id, error: {
    code: -32000, message: "No\naccess.\u001b[2J\u2028Retry later.", data: { code: "forbidden" },
  } });
  else if (params.name === "large") send({ id, result: { output: "x".repeat(300000) } });
  else if (params.name === "credential") send({ id, result: { output: [{ [process.env.DEMO_KEY]: true }] } });
  else send({ id, result: { output: params.input } });
}
