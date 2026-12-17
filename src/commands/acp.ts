import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { stapleHome } from "../config/home.js";
import { AcpBridge } from "../core/acp.js";
import { readAcpUsage, type AcpUsage } from "../core/telemetry/acp-usage.js";
import { assertAttemptOptions } from "../core/telemetry/attempts.js";
import { StapleError } from "../core/types.js";

export function usageLine(row: AcpUsage): string {
  const context = row.context ? `${row.context.used ?? "?"}/${row.context.size ?? "?"}` : "unknown";
  const cost = row.cost ? `${row.cost.amount} ${row.cost.currency}` : "unknown";
  return `${row.harness} session ${row.sessionRef} · context ${context} · cost ${cost} · tokens ${row.totalTokens ?? "unknown"} (${row.reportedTurns} reported turns)`;
}

export async function runAcpCommand(args: string[]): Promise<void> {
  const split = args.indexOf("--");
  const { positionals, values } = parseArgs({
    args: split < 0 ? args : args.slice(0, split), allowPositionals: true,
    options: {
      harness: { type: "string" }, provider: { type: "string" }, account: { type: "string" },
      model: { type: "string" }, json: { type: "boolean" },
    },
  });
  const home = stapleHome();
  if (positionals.length === 1 && positionals[0] === "usage" && split < 0) {
    if (Object.keys(values).some((key) => key !== "json")) throw new StapleError("validation", "Use staple acp usage [--json].");
    const rows = readAcpUsage(home);
    if (values.json) console.log(JSON.stringify(rows));
    else if (!rows.length) console.log("No ACP usage recorded. Enable capture with staple budget capture on.");
    else for (const row of rows) console.log(usageLine(row));
    return;
  }
  const command = args[split + 1];
  if (split < 0 || !command || positionals.length || values.json) {
    throw new StapleError("validation", "Use staple acp [--harness ID] [--provider P --account A] -- <executable> [args...] or staple acp usage [--json].");
  }
  const { harness, provider, account, model } = values;
  assertAttemptOptions({ harness, provider, account });
  if (model !== undefined && (!model.trim() || model.length > 256)) throw new StapleError("validation", "--model needs a model id of up to 256 characters.");
  // The published entry dispatches both commands. Source checkouts have two entry points.
  const mcpArgs = process.argv[1]?.endsWith(".ts")
    ? ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../mcp.ts", import.meta.url))]
    : undefined;
  const bridge = new AcpBridge(home, { harness, provider, account, model }, mcpArgs);
  const child = spawn(command, args.slice(split + 2), { stdio: ["pipe", "pipe", "inherit"], shell: false });
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const stop = () => child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  child.stdin.on("error", () => input.close());
  input.on("line", (line) => {
    if (!child.stdin.write(bridge.request(line) + "\n")) input.pause();
  });
  child.stdin.on("drain", () => input.resume());
  input.on("close", () => child.stdin.end());
  output.on("line", (line) => {
    bridge.observe(line);
    if (!process.stdout.write(line + "\n")) output.pause();
  });
  const resume = () => output.resume();
  process.stdout.on("drain", resume);
  try {
    const [code] = await once(child, "close");
    process.exitCode = code ?? 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.stdout.off("drain", resume);
    input.close();
    output.close();
    bridge.close();
  }
}
