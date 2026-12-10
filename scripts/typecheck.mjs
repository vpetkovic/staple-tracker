/**
 * Run all three TypeScript projects (root, browser app, MCP views) in parallel.
 * Exits non-zero if any compilation reports errors, streaming each project's diagnostics.
 */
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tscBin = join(repoRoot, "node_modules", "typescript", "bin", "tsc");

const projects = [
  { name: "root", args: ["--noEmit"] },
  { name: "ui-app", args: ["--noEmit", "-p", "src/ui/app/tsconfig.json"] },
  { name: "views", args: ["--noEmit", "-p", "src/views/tsconfig.json"] },
];

const results = await Promise.all(
  projects.map(
    ({ name, args }) =>
      new Promise((resolveResult) => {
        const child = spawn(process.execPath, [tscBin, ...args], {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk) => (output += String(chunk)));
        child.stderr.on("data", (chunk) => (output += String(chunk)));
        child.on("close", (code) => resolveResult({ name, code: code ?? 1, output }));
      }),
  ),
);

let failed = false;
for (const result of results) {
  if (result.output.trim()) {
    const stream = result.code === 0 ? process.stdout : process.stderr;
    stream.write(`[typecheck:${result.name}]\n${result.output}`);
  }
  if (result.code !== 0) failed = true;
}

process.exit(failed ? 1 : 0);
