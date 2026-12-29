// A standalone stdio peer. Deliberately holds some acknowledgements open.
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

let trace;
const send = fields => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...fields }) + "\n");
const log = text => appendFileSync(trace, text + "\n");
const callbacks = new Map();
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, error } = JSON.parse(line);
  if (method === "initialize") {
    trace = params.config.trace;
    log("start " + process.pid);
    send({ id, result: { version: "1.0" } });
  } else if (method === "shutdown") {
    send({ id, result: null });
    break;
  } else if (method === "$/cancel") log("cancel");
  else if (method === "event.deliver") {
    const { name, event, invocationId } = params;
    log([name, event.name, event.identifier, event.key].join(" "));
    if (name === "crash") process.exit(2);
    if (name === "slow") continue;
    if (name === "fail") {
      send({ id, error: { code: -32000, message: "Private details", data: { code: "internal_error" } } });
    } else if (name === "comment" || name === "budget") {
      const pending = { id, name, count: name === "budget" ? 6 : 1 };
      for (let i = 0; i < pending.count; i++) {
        const key = invocationId + "-" + i;
        callbacks.set(key, pending);
        send({ id: key, method: "comment.add", params: { invocationId, ref: event.identifier, body: "Note " + i } });
      }
    } else send({ id, result: null });
  } else {
    const pending = callbacks.get(id);
    callbacks.delete(id);
    log(error ? "denied" : "written");
    if (--pending.count === 0 && (pending.name === "budget" || existsSync(trace + ".ack"))) send({ id: pending.id, result: null });
  }
}
