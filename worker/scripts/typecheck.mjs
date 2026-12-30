/**
 * Typecheck the sync service, once per platform: the Cloudflare entry against the Workers types
 * (`tsconfig.json`), and the self-hosted Node entry against `@types/node` (`tsconfig.node.json`).
 *
 * Outside CI (unless `--no-cache` or `STAPLE_TYPECHECK_NO_CACHE=1` is set):
 *   1. Runs `wrangler types` only when `worker-configuration.d.ts` is missing or
 *      `wrangler.toml` / `package-lock.json` changed.
 *   2. Runs `tsc --noEmit --incremental` with a `.tsbuildinfo` per project in `.cache/`, skipping
 *      `tsc` when every file in the previous clean program and source tree is unchanged.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(workerRoot, ".cache");
const wranglerBin = join(workerRoot, "node_modules", ".bin", process.platform === "win32" ? "wrangler.cmd" : "wrangler");
const tscBin = join(workerRoot, "node_modules", "typescript", "bin", "tsc");
const typesFile = join(workerRoot, "worker-configuration.d.ts");
const typesStampPath = join(cacheDir, "wrangler-types.stamp");
const projects = [
  { config: "tsconfig.json", name: "worker" },
  { config: "tsconfig.node.json", name: "worker-node" },
];

const SRC_EXT_RE = /\.(?:[cm]?[jt]sx?|d\.[cm]?ts)$/;

function walkFiles(dir, out) {
  let st;
  try {
    st = statSync(dir);
  } catch {
    return;
  }
  if (st.isFile()) {
    if (SRC_EXT_RE.test(dir)) out.push(dir);
    return;
  }
  if (!st.isDirectory()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".wrangler" || entry.name === ".cache") continue;
    const child = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(child, out);
    else if (entry.isFile() && SRC_EXT_RE.test(entry.name)) out.push(child);
  }
}

function hashFileStats(paths) {
  const hash = createHash("sha256");
  hash.update(`node:${process.version}\n`);
  for (const abs of [...new Set(paths)].sort()) {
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

function computeWranglerTypesFingerprint() {
  return hashFileStats([
    join(workerRoot, "wrangler.toml"),
    join(workerRoot, "package-lock.json"),
  ]);
}

function computeTscFingerprint(buildInfoPath) {
  const files = [
    ...projects.map(({ config }) => join(workerRoot, config)),
    join(workerRoot, "package-lock.json"),
    join(workerRoot, "wrangler.toml"),
    join(workerRoot, "vitest.config.ts"),
    typesFile,
  ];
  for (const rel of ["src", "test", "scripts"]) {
    walkFiles(join(workerRoot, rel), files);
  }
  if (existsSync(buildInfoPath)) {
    try {
      const info = JSON.parse(readFileSync(buildInfoPath, "utf8"));
      const fileNames = info?.program?.fileNames;
      if (Array.isArray(fileNames)) {
        const infoDir = dirname(buildInfoPath);
        for (const raw of fileNames) {
          if (typeof raw !== "string") continue;
          const abs = resolve(infoDir, raw);
          if (!abs.includes(`${join("node_modules", "")}`)) files.push(abs);
        }
      }
    } catch {
      return null;
    }
  }
  return hashFileStats(files);
}

const noCache =
  process.argv.includes("--no-cache") ||
  process.env.STAPLE_TYPECHECK_NO_CACHE === "1" ||
  Boolean(process.env.CI);

if (!noCache) mkdirSync(cacheDir, { recursive: true });

// 1. Generate worker-configuration.d.ts when needed
const typesFp = computeWranglerTypesFingerprint();
const needWranglerTypes =
  noCache || !existsSync(typesFile) || readStamp(typesStampPath) !== typesFp;

if (needWranglerTypes) {
  const res = spawnSync(wranglerBin, ["types"], {
    cwd: workerRoot,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
  if (!noCache) writeFileSync(typesStampPath, `${typesFp}\n`);
}

// 2. Run tsc --noEmit for each project in parallel (incremental + fingerprinted locally)
function runTsc(args) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, args, {
      cwd: workerRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => {
      resolveResult({ status: status ?? 1, stdout, stderr });
    });
  });
}

async function check({ config, name }) {
  const args = [tscBin, "--noEmit", "-p", config];
  if (process.stdout.isTTY) args.push("--pretty");
  if (noCache) return runTsc(args);

  const buildInfoPath = join(cacheDir, `${name}.tsbuildinfo`);
  const stampPath = join(cacheDir, `${name}-tsc.stamp`);
  const prevStamp = readStamp(stampPath);
  const beforeFp = prevStamp && existsSync(buildInfoPath) ? computeTscFingerprint(buildInfoPath) : null;
  if (beforeFp && beforeFp === prevStamp) return { status: 0, stdout: "", stderr: "" };

  const res = await runTsc([...args, "--incremental", "--tsBuildInfoFile", buildInfoPath]);
  if (res.status === 0) {
    const afterFp = computeTscFingerprint(buildInfoPath);
    if (afterFp) writeFileSync(stampPath, `${afterFp}\n`);
  } else {
    rmSync(stampPath, { force: true });
  }
  return res;
}

// Both run in parallel even when one fails, so one pass shows every error cleanly.
const results = await Promise.all(projects.map(check));
for (const res of results) {
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
}
process.exit(Math.max(...results.map((res) => res.status)));
