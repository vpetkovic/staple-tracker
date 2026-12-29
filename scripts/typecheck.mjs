/**
 * Run all three TypeScript projects (root, browser app, MCP views) in parallel.
 * Exits non-zero if any compilation reports errors, streaming each project's diagnostics.
 *
 * Outside CI (unless `--no-cache` or `STAPLE_TYPECHECK_NO_CACHE=1` is set), each project
 * uses `--incremental` with `.cache/typecheck/<name>.tsbuildinfo` and skips spawning `tsc`
 * when every file in the previous clean program (plus the project's include trees and
 * lockfile) is unchanged.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tscBin = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
const cacheDir = join(repoRoot, ".cache", "typecheck");

const projects = [
  {
    name: "root",
    args: ["--noEmit"],
    configFile: "tsconfig.json",
    includeRoots: ["src", "test", "scripts"],
    excludePrefixes: ["src/ui/app", "src/views"],
  },
  {
    name: "ui-app",
    args: ["--noEmit", "-p", "src/ui/app/tsconfig.json"],
    configFile: "src/ui/app/tsconfig.json",
    includeRoots: ["src/ui/app/src", "src/ui/app/vite.config.ts"],
    excludePrefixes: [],
  },
  {
    name: "views",
    args: ["--noEmit", "-p", "src/views/tsconfig.json"],
    configFile: "src/views/tsconfig.json",
    includeRoots: ["src/views"],
    excludePrefixes: ["src/views/dist"],
  },
];

const TS_EXT_RE = /\.(?:[cm]?tsx?|d\.[cm]?ts)$/;

function walkTsFiles(rootDir, relBase, excludePrefixes, out) {
  const full = join(rootDir, relBase);
  let st;
  try {
    st = statSync(full);
  } catch {
    return;
  }
  if (st.isFile()) {
    if (TS_EXT_RE.test(relBase)) out.push(full);
    return;
  }
  if (!st.isDirectory()) return;
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const childRel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (excludePrefixes.some((prefix) => childRel === prefix || childRel.startsWith(`${prefix}/`))) continue;
    if (entry.isDirectory()) {
      walkTsFiles(rootDir, childRel, excludePrefixes, out);
    } else if (entry.isFile() && TS_EXT_RE.test(entry.name)) {
      out.push(join(rootDir, childRel));
    }
  }
}

export function computeProjectFingerprint(rootDir, project, buildInfoPath) {
  const files = new Set();
  files.add(join(rootDir, project.configFile));
  files.add(join(rootDir, "package-lock.json"));

  const included = [];
  for (const inc of project.includeRoots) {
    walkTsFiles(rootDir, inc, project.excludePrefixes, included);
  }
  for (const file of included) files.add(file);

  // Include every file in tsc's own transitive program graph from the previous clean build
  // (captures cross-project imports such as ui-app importing src/core/* or test/fixtures/*).
  if (existsSync(buildInfoPath)) {
    try {
      const info = JSON.parse(readFileSync(buildInfoPath, "utf8"));
      const fileNames = info?.program?.fileNames;
      if (Array.isArray(fileNames)) {
        const infoDir = dirname(buildInfoPath);
        for (const raw of fileNames) {
          if (typeof raw !== "string") continue;
          const abs = resolve(infoDir, raw);
          if (!abs.includes(`${join("node_modules", "")}`)) files.add(abs);
        }
      }
    } catch {
      return null;
    }
  }

  const hash = createHash("sha256");
  hash.update(`node:${process.version}\n`);
  for (const abs of [...files].sort()) {
    try {
      const st = statSync(abs);
      hash.update(`${abs}\0${st.size}\0${st.mtimeMs}\n`);
    } catch {
      hash.update(`${abs}\0MISSING\n`);
    }
  }
  return hash.digest("hex");
}

function readStamp(path) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

function runTsc(args, cwd) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, [tscBin, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += String(chunk)));
    child.stderr.on("data", (chunk) => (output += String(chunk)));
    child.on("close", (code) => resolveResult({ code: code ?? 1, output }));
  });
}

async function main() {
  const noCache =
    process.argv.includes("--no-cache") ||
    process.env.STAPLE_TYPECHECK_NO_CACHE === "1" ||
    Boolean(process.env.CI);

  if (!noCache) mkdirSync(cacheDir, { recursive: true });

  const results = await Promise.all(
    projects.map(async (project) => {
      if (noCache) {
        const res = await runTsc(project.args, repoRoot);
        return { name: project.name, ...res };
      }

      const buildInfoPath = join(cacheDir, `${project.name}.tsbuildinfo`);
      const stampPath = join(cacheDir, `${project.name}.stamp`);
      const prevStamp = readStamp(stampPath);
      const beforeFp =
        prevStamp && existsSync(buildInfoPath)
          ? computeProjectFingerprint(repoRoot, project, buildInfoPath)
          : null;

      if (beforeFp && beforeFp === prevStamp) {
        return { name: project.name, code: 0, output: "" };
      }

      const res = await runTsc(
        [...project.args, "--incremental", "--tsBuildInfoFile", buildInfoPath],
        repoRoot,
      );
      if (res.code === 0) {
        const afterFp = computeProjectFingerprint(repoRoot, project, buildInfoPath);
        if (afterFp) writeFileSync(stampPath, `${afterFp}\n`);
      } else {
        rmSync(stampPath, { force: true });
      }
      return { name: project.name, ...res };
    }),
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
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
