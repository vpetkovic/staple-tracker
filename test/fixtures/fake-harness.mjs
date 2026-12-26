/**
 * An agent program with two ways to reach staple, for tests that need the process it runs under.
 * Start it with `argv0` naming the agent (`claude`). Its one argument is JSON: a list of
 * `{args, env, call?}`, each run as its own child. With `call`, the child is an MCP server and the
 * call is made to it. Prints the list of answers, each parsed.
 */
import { spawn } from "node:child_process";

const steps = JSON.parse(process.argv[2]);

function run({ args, env, call }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.on("error", reject);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const answer = call && out.split("\n").find((line) => line.includes('"id":2'));
      if (!answer) return;
      child.stdin.end();
      resolve(JSON.parse(JSON.parse(answer).result.content[0].text));
    });
    child.on("close", () => (call ? reject(new Error(`no answer: ${out}`)) : resolve(JSON.parse(out))));
    if (!call) return child.stdin.end();
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: call });
  });
}

const answers = [];
for (const step of steps) answers.push(await run(step));
console.log(JSON.stringify(answers));
