/**
 * Build the publishable `staple-cli` package by running `build:ui` and `build:views`
 * in parallel (their inputs and outputs are disjoint) before assembling the package.
 */
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const tsxBin = join(repoRoot, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");

function run(cmd, args) {
  return new Promise((resolveCode) => {
    const child = spawn(cmd, args, { cwd: repoRoot, stdio: "inherit" });
    child.on("close", (code) => resolveCode(code ?? 1));
  });
}

const [uiCode, viewsCode] = await Promise.all([
  run(npmCmd, ["run", "build:ui"]),
  run(npmCmd, ["run", "build:views"]),
]);
if (uiCode !== 0 || viewsCode !== 0) {
  process.exit(uiCode !== 0 ? uiCode : viewsCode);
}

const pkgCode = await run(tsxBin, ["scripts/build-package.ts", ...process.argv.slice(2)]);
process.exit(pkgCode);
