/**
 * A2 acceptance: the packed `staple-cli` tarball works outside this repository.
 *
 * Everything else in the suite runs staple through `tsx src/…`, which silently supplies
 * the whole repository — TypeScript, node_modules, the UI bundle at its source path.
 * That proves the product and proves nothing about the artifact. This file packs the
 * real payload with `npm pack`, installs the tarball into a throwaway prefix with no
 * network, and then drives the installed `staple` binary from a directory that is not
 * inside this project and has no node_modules anywhere near it.
 *
 * The payload is the one this run's globalSetup built with `buildPackage()` from the
 * current source (`testPackageDir()`, STA-250). This file used to call `buildPackage()`
 * itself mid-suite. Pointed at the shared `dist-package/`, that deleted and rewrote the
 * directory two other files were reading.
 *
 * What that arrangement is designed to catch:
 *   - an unbundled dependency (nothing is installed alongside, so it cannot resolve);
 *   - a runtime reach for src/, tsx, or the checkout (none of them exist there);
 *   - UI assets resolved relative to the repository rather than to the running bundle;
 *   - an MCP surface that only exists as an npm script rather than in the binary.
 *
 * It is deliberately slow and deliberately not skippable: `npm pack` and the install
 * both read from local files only, so there is no network condition to skip on.
 */
import { createHash } from "node:crypto";
import { CLIENT_PROTOCOL } from "../src/core/cloud/client.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WORKSPACE_LATEST_VERSION } from "../src/core/migrations/workspace/index.js";
import { HUB_LATEST_VERSION } from "../src/core/migrations/hub/index.js";
import { bareEnv, freePort, removeDir, REPO_ROOT, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";

/** Pack + install is a minute of work on a cold cache; do it once. */
const SETUP_TIMEOUT = 300_000;
/** Starting a real process and waiting on a socket does not fit the 5s default. */
const PROCESS_TIMEOUT = 60_000;

let staging: string;
/** Where the tarball is installed. Has node_modules. */
let prefix: string;
/** Where staple is *used*. Outside the repo, outside the prefix, no node_modules. */
let project: string;
let home: string;
let stapleBin: string;
let tarball: string;
let artifactVersion: string;
let tarballEntries: string[];

function env(extra: Record<string, string> = {}): Record<string, string> {
  // bareEnv already strips every STAPLE_* variable. NODE_PATH is cleared on top: a
  // module directory injected through the environment would hide an unbundled import,
  // which is exactly the failure this file exists to detect.
  const base = bareEnv({ STAPLE_HOME: home, ...extra });
  delete base.NODE_PATH;
  return base;
}

function runStaple(args: string[], cwd = project) {
  const result = spawnSync(stapleBin, args, {
    cwd,
    env: env(),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

beforeAll(() => {
  staging = tempDir("pkg-staging");
  prefix = tempDir("pkg-prefix");
  project = tempDir("pkg-project");
  home = tempDir("pkg-home");

  // The version buildPackage() stamps into the artifact is the source package.json's.
  artifactVersion = (JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string })
    .version;

  // `npm pack <dir>` produces exactly what `npm publish` would upload. It reads the
  // payload and writes the tarball into this file's own staging directory.
  const packed = spawnSync("npm", ["pack", testPackageDir(), "--pack-destination", staging, "--json"], {
    encoding: "utf8",
    timeout: 120_000,
  });
  expect(packed.status, `npm pack failed: ${packed.stderr}`).toBe(0);
  const [manifest] = JSON.parse(packed.stdout) as [
    { filename: string; files: Array<{ path: string }> },
  ];
  tarball = join(staging, manifest.filename);
  tarballEntries = manifest.files.map((file) => file.path).sort();

  // A prefix npm will treat as a project root, so node_modules lands where we expect.
  writeFileSync(
    join(prefix, "package.json"),
    JSON.stringify({ name: "staple-tarball-host", version: "0.0.0", private: true }),
  );

  // --offline is the assertion, not an optimisation: the artifact declares no
  // dependencies, so a correct tarball installs with the network unavailable. If this
  // ever needs the registry, something crept back into `dependencies`.
  const installed = spawnSync(
    "npm",
    ["install", tarball, "--offline", "--no-audit", "--no-fund", "--ignore-scripts"],
    { cwd: prefix, encoding: "utf8", timeout: 180_000 },
  );
  expect(installed.status, `npm install failed: ${installed.stderr}`).toBe(0);

  stapleBin = join(prefix, "node_modules", ".bin", "staple");
}, SETUP_TIMEOUT);

afterAll(() => {
  for (const dir of [staging, prefix, project, home]) removeDir(dir);
});

describe("the packed artifact", () => {
  it("publishes as staple-cli with one bin named staple", () => {
    const pkg = JSON.parse(
      readFileSync(join(prefix, "node_modules", "staple-cli", "package.json"), "utf8"),
    ) as { name: string; bin: Record<string, string>; engines: Record<string, string> };

    expect(pkg.name).toBe("staple-cli");
    expect(pkg.bin).toEqual({ staple: "staple.mjs" });
    expect(pkg.engines.node).toBe(">=22.16.0 <23 || >=24");
  });

  it("names the GitHub repository, which npm provenance requires to match the publishing repo", () => {
    const pkg = JSON.parse(
      readFileSync(join(prefix, "node_modules", "staple-cli", "package.json"), "utf8"),
    ) as { repository?: { type: string; url: string } };

    expect(pkg.repository).toEqual({
      type: "git",
      url: "git+https://github.com/vpetkovic/staple-tracker.git",
    });
  });

  it("declares the workspace schema, channel, and commit its bundle was built from", () => {
    const pkg = JSON.parse(
      readFileSync(join(prefix, "node_modules", "staple-cli", "package.json"), "utf8"),
    ) as { staple: { workspaceSchema: number; hubSchema: number; channel: string; commit?: string } };

    // The installer reads workspaceSchema/hubSchema so `staple install status` and
    // `doctor` can say which workspace a runtime opens without executing it; release
    // automation and self-update read channel and commit.
    const expectedChannel =
      process.env.RELEASE_CHANNEL?.trim() || (/-nightly\.\d{8}\.\d+$/.test(artifactVersion) ? "nightly" : "dev");
    expect(pkg.staple.workspaceSchema).toBe(WORKSPACE_LATEST_VERSION);
    expect(pkg.staple.hubSchema).toBe(HUB_LATEST_VERSION);
    expect(pkg.staple.channel).toBe(expectedChannel);
    expect(pkg.staple.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("ships derived release impact and the hashes of released and bundled skills", () => {
    const dir = join(prefix, "node_modules", "staple-cli");
    const { engines, staple } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const skill = createHash("sha256").update(readFileSync(join(dir, "skills/staple/SKILL.md"))).digest("hex");
    const url = staple.channel === "stable" ? `releases/tag/v${artifactVersion}` : `commit/${staple.commit}`;
    expect(staple.release).toEqual({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      notesUrl: `https://github.com/vpetkovic/staple-tracker/${url}`,
      highlights: expect.any(Array), manualActions: expect.any(Array),
      derived: {
        workspaceSchemaFrom: expect.any(Number), workspaceSchemaTo: WORKSPACE_LATEST_VERSION,
        hubSchemaFrom: expect.any(Number), hubSchemaTo: HUB_LATEST_VERSION,
        skillSha256: skill, skillChanged: expect.any(Boolean),
        releasedSkillHashes: expect.arrayContaining([skill, "2ae8d43e25b6af5915a663184d446f52a79e49c561b85acb1f6b69b5770befa2"]),
        workerProtocolMin: CLIENT_PROTOCOL, workerCapabilities: [], nodeEngine: engines.node,
      },
    });
    if (staple.channel === "stable" || (staple.channel === "nightly" && process.env.RELEASE_NOTES_FILE)) {
      expect(staple.release.highlights.length).toBeGreaterThan(0);
    }
  });

  it("installs the skill it carries, recognizing released copies by its own manifest", () => {
    const dir = join(prefix, "node_modules", "staple-cli");
    const run = (...args: string[]) =>
      spawnSync(stapleBin, ["skill", ...args, "--json"], {
        cwd: project,
        env: env({ HOME: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" }),
        encoding: "utf8",
        timeout: 60_000,
      });
    const installed = run("install", "--harness", "agents", "--yes");
    expect(installed.status, installed.stderr).toBe(0);
    const skill = join(home, ".agents", "skills", "staple");
    expect(readFileSync(join(skill, "SKILL.md"))).toEqual(readFileSync(join(dir, "skills/staple/SKILL.md")));
    expect(JSON.parse(readFileSync(join(skill, ".staple-skill.json"), "utf8")).version).toBe(artifactVersion);
    // Without its marker the copy is recognized only by the package's released hashes.
    rmSync(join(skill, ".staple-skill.json"));
    expect(JSON.parse(run("status").stdout).skills).toMatchObject([{ classification: "adoptable" }]);
  });

  it("declares no dependencies, so nothing else is installed beside it", () => {
    const pkg = JSON.parse(
      readFileSync(join(prefix, "node_modules", "staple-cli", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).toEqual({});

    // The whole install is staple-cli, its bin shims, and npm's own bookkeeping.
    const installedPackages = JSON.parse(
      spawnSync("npm", ["ls", "--json", "--depth", "0"], {
        cwd: prefix,
        encoding: "utf8",
      }).stdout,
    ) as { dependencies?: Record<string, unknown> };
    expect(Object.keys(installedPackages.dependencies ?? {})).toEqual(["staple-cli"]);
  });

  it("ships the installable agent skill from the same source as this release", () => {
    const skill = "skills/staple/SKILL.md";
    expect(tarballEntries).toContain(skill);
    expect(readFileSync(join(prefix, "node_modules", "staple-cli", skill), "utf8")).toBe(
      readFileSync(join(REPO_ROOT, skill), "utf8"),
    );
  });

  it("ships runtime output and agent guidance only — no sources, no tests, no lockfile", () => {
    // Vite's asset filenames carry a content hash that moves whenever anyone touches
    // src/ui/app, so they are matched by shape. Everything else is pinned exactly:
    // adding a file to the published payload has to change this list.
    const hashed = tarballEntries.filter((entry) => entry.startsWith("assets/assets/"));
    const runtimeChunks = tarballEntries.filter((entry) => entry.startsWith("chunks/"));
    expect(tarballEntries.filter((entry) => !hashed.includes(entry) && !runtimeChunks.includes(entry))).toEqual([
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES.md",
      "assets/index.html",
      "package.json",
      "skills/staple/SKILL.md",
      "staple.mjs",
      // The MCP Apps views `staple mcp` serves, one self-contained file each.
      "views/about.html",
      "views/progress.html",
      "views/queue.html",
      "views/retract.html",
      "views/thread.html",
      "views/ticket.html",
      "views/unscaffold.html",
    ]);
    expect(runtimeChunks.length).toBeGreaterThan(0);
    for (const entry of runtimeChunks) {
      expect(entry).toMatch(/^chunks\/[\w.-]+\.mjs$/);
    }
    expect(hashed.length).toBeGreaterThan(0);
    // Three shapes, and only three. The first bundle (index-<hash>.js/css, the Tasks
    // page); the LAZY chunks the page loads when it first needs them
    // (chunk-<name>-<hash>.js, plus a stylesheet for the few that carry one): every other
    // view, the detail drawer, the dialogs, and `icon-previews.generated`, the Lucide
    // components the glyph picker previews (design/web-ui.md, "Glyph picker"); and the two
    // Geist variable fonts vendored by the design layer, content-hashed like the
    // rest. Anything else appearing under assets/ is a payload regression, which is the
    // whole point of matching by shape instead of counting files.
    for (const entry of hashed) {
      expect(entry).toMatch(
        /^assets\/assets\/(index-[\w-]{8}\.(js|css)|chunk-[\w.-]+-[\w-]{8}\.(js|css)|Geist(Mono)?-Variable-[\w-]+\.woff2)$/,
      );
    }
    // Exactly one first bundle: a second `index-` file would be a lazy chunk named like the
    // entry, which is what the `chunk-` prefix (vite.config.ts) exists to rule out.
    expect(hashed.filter((entry) => /\/index-[\w-]+\.js$/.test(entry))).toHaveLength(1);
    expect(hashed.filter((entry) => /\/index-[\w-]+\.css$/.test(entry))).toHaveLength(1);
    // The heavy surfaces are split out of the first bundle, each once. A build that folded
    // one back in (a static import of a view, the drawer or the icon catalog) is the regression.
    for (const lazy of ["GraphView", "IssueDetailPanel", "SettingsDialog", "icon-catalog", "icon-previews.generated"]) {
      expect(hashed.filter((entry) => entry.startsWith(`assets/assets/chunk-${lazy}-`) && entry.endsWith(".js")), lazy).toHaveLength(1);
    }
    // Named explicitly so a font silently failing to bundle — which degrades the
    // whole app to a fallback typeface without breaking anything — fails here.
    expect(hashed.filter((entry) => entry.endsWith(".woff2"))).toHaveLength(2);
  });

  it("carries no TypeScript, no tsx and no node_modules", () => {
    expect(tarballEntries.some((entry) => entry.endsWith(".ts"))).toBe(false);
    expect(tarballEntries.some((entry) => entry.includes("node_modules"))).toBe(false);
    expect(tarballEntries.some((entry) => entry.startsWith("src/"))).toBe(false);
    expect(tarballEntries.some((entry) => entry.startsWith("test/"))).toBe(false);
  });

  it("leaves only Node built-ins as imports of the bundle", () => {
    const pkgDir = join(prefix, "node_modules", "staple-cli");
    const files = [
      join(pkgDir, "staple.mjs"),
      ...tarballEntries.filter((entry) => entry.startsWith("chunks/")).map((entry) => join(pkgDir, entry)),
    ];
    const specifiers: string[] = [];
    // esbuild emits all static ESM imports at the head of each module; match exact
    // static ESM import grammar (named, namespace, default, or side-effect).
    const staticImport =
      /(?:^|[;\n])import(?:\s*(?:\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s+[\w$]+))?)\s*from\s*|\s*)"([^"]+)"/g;
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      for (const match of code.matchAll(staticImport)) {
        const spec = match[1];
        if (spec && !spec.startsWith("./") && !spec.startsWith("../")) specifiers.push(spec);
      }
    }
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => !s.startsWith("node:"))).toEqual([]);
  });
});

describe("the installed binary, run from outside this repository", () => {
  it("is not standing in a directory that could supply modules", () => {
    // If this ever fails the rest of the file proves much less than it claims to.
    expect(existsSync(join(project, "node_modules"))).toBe(false);
    expect(project.startsWith(prefix)).toBe(false);
  });

  it("reports its version", () => {
    const result = runStaple(["--version"]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(artifactVersion);
  });

  it("prints just the version or the packaged identity in either argument order", () => {
    const { staple } = JSON.parse(readFileSync(join(prefix, "node_modules", "staple-cli", "package.json"), "utf8"));
    expect(runStaple(["-v"]).stdout).toBe(artifactVersion + "\n");
    for (const args of [["--version", "--json"], ["--json", "--version"]]) {
      const result = runStaple(args);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        version: artifactVersion, channel: staple.channel, commit: staple.commit, installMode: "npx",
        workspaceSchema: WORKSPACE_LATEST_VERSION, hubSchema: HUB_LATEST_VERSION,
      });
    }
  });

  it("prints usage for --help", () => {
    const result = runStaple(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("staple");
    expect(result.stdout).toContain("init");
  });

  it("initializes a workspace in a plain directory", () => {
    const result = runStaple(["init"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Created workspace");
    expect(existsSync(join(project, ".staple", "staple.db"))).toBe(true);
  });

  it("creates an issue and lists it back as JSON", () => {
    const created = runStaple(["new", "packaged runtime works", "-p", "high"]);
    expect(created.status, created.stderr).toBe(0);

    const listed = runStaple(["ls", "--json"]);
    expect(listed.status, listed.stderr).toBe(0);
    const issues = JSON.parse(listed.stdout) as Array<{ title: string; priority: string }>;
    expect(issues.map((issue) => issue.title)).toContain("packaged runtime works");
    expect(issues.find((issue) => issue.title === "packaged runtime works")?.priority).toBe("high");
  });

  it("serves the bundled UI assets, not the repository's", async () => {
    const port = await freePort();
    const child = spawn(stapleBin, ["ui", "--port", String(port), "--no-open"], {
      cwd: project,
      env: env(),
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));

    try {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !stdout.includes(`http://localhost:${port}/`)) {
        await new Promise((r) => setTimeout(r, 50));
      }
      // The startup line is the contract a wrapper script greps for.
      expect(stdout, stderr).toContain(`staple ui — `);
      expect(stdout).toContain(`http://localhost:${port}/`);
      // The build hint means asset resolution fell back to a repository path that is
      // not there — the precise regression this ticket's server.ts seam prevents.
      expect(stderr).not.toContain("npm run build:ui");

      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      // The real Vite bundle, not the "UI not built" placeholder.
      expect(html).toContain("/assets/index-");
      expect(html).not.toContain("the UI bundle has not been built");

      // …and the hashed asset it points at is actually served from the package. Vite
      // emits the reference relative (`./assets/…`), so it is resolved against the page.
      const assetPath = /src="(\.?\/assets\/[^"]+\.js)"/.exec(html)?.[1];
      expect(assetPath, html.slice(0, 400)).toBeDefined();
      const asset = await fetch(new URL(assetPath!, `http://127.0.0.1:${port}/`));
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toContain("javascript");
    } finally {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  }, PROCESS_TIMEOUT);

  it("answers an MCP handshake on the same binary via `staple mcp`", async () => {
    const child = spawn(stapleBin, ["mcp"], {
      cwd: project,
      env: env({ STAPLE_AGENT: "tarball-test" }),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let buffer = "";
    let banner = "";
    const pending = new Map<number, (message: Record<string, unknown>) => void>();
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        const message = JSON.parse(line) as { id?: number };
        if (message.id !== undefined && pending.has(message.id)) {
          pending.get(message.id)!(message as Record<string, unknown>);
          pending.delete(message.id);
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => (banner += chunk.toString("utf8")));

    let nextId = 1;
    const rpc = (method: string, params: unknown): Promise<Record<string, unknown>> => {
      const id = nextId++;
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => reject(new Error(`${method} timed out. stderr: ${banner}`)), 30_000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolvePromise(message);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    };

    try {
      const initialized = (await rpc("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "a2-tarball-test", version: "0" },
      })) as { result?: { serverInfo?: { name?: string } } };
      expect(initialized.result?.serverInfo?.name).toBeTruthy();
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

      const listed = (await rpc("tools/list", {})) as { result?: { tools?: Array<{ name: string }> } };
      const tools = listed.result?.tools ?? [];
      // The same tools scripts/smoke-mcp.ts exercises against the source tree.
      // 40, plus hub_unregister / hub_prune / cross_unlink, cloud_status, and
      // the conflict lane's conflict_list / conflict_resolve, and record_budget_sample.
      // Execution attempts added record_attempt_event (48), and the telemetry reads
      // list_attempts, get_attempt, get_budget and list_budget_samples (52),
      // and the explicit estimate write set_estimate (53), compare_plans (54), and
      // timing_quality (55), calibration_cohorts (56), and forecast (57), and
      // forget_budget_samples (58), start_run, run_status and stop_run (61), and
      // pause_run, resume_run and continue_run (64), and mark_milestone_criterion (65),
      // and list_files, attach_file, export_file and remove_file (69), and the MCP Apps
      // about view's show_about (70), the ticket card's show_ticket (71), the
      // progress view's show_progress (72), the queue view's show_queue (73), and the
      // app-only approve_gate_from_view and request_changes_from_view the views' buttons call (75).
    // The plan layer then added list_ideas, get_idea, list_horizons, capture_idea, update_idea,
    // start_idea, unlink_idea and the app-only reset_idea_baseline (83), and scaffold_idea (84).
    // The attention list added attention (88). The ticket branch added set_branch (89).
    // The one-call handoff added checkpoint (90). Converting a misfiled ticket added convert_to_idea (91). Importing an idea from a file added import_idea (92).
    // Following work in a conversation added follow_items, unfollow_items and list_thread (95).
    // What changed since the last read added thread_snapshot and mark_thread_read (97).
    // The In this thread card added show_thread (98).
    // Planning from the card added capture_idea_from_view, ask_question_from_view and answer_question_from_view (101).
    // Comment and edit from the card added comment_from_view and edit_from_view (103).
    // Open in Staple's Remember on this machine added the app-only set_open_destination_from_view (104).
    // CLI/MCP parity added list_document_revisions, check_guide, list_settings, dismiss_attention and list_acp_usage (109).
    // STA-780 added catch_up (110).
    // Marking any ticket's criterion added mark_criterion (120).
    // Taking back a mistaken comment added retract_comment and the app-only restore_comment (122).
    // Voiding a mistake added void_issue and the app-only void_from_view and restore_from_view (125).
    // Taking a document back added revert_document, retract_document and restore_document (128).
    // Agent flows added flow_read and flow_write (130).
    // Reviews, checks and findings added record_flow_evidence (131).
    // Recording what came of a stage added record_flow_outcome (132).
    // Undoing a scaffold added unscaffold_idea and unscaffold_from_view (134).
    // Taking an actor's work back added retract_actor and retract_actor_from_view (136).
      expect(tools).toHaveLength(147);
      expect(tools.map((tool) => tool.name)).toContain("list_tasks");

      // A real call, so this proves the workspace path too, not just the handshake.
      const called = (await rpc("tools/call", {
        name: "list_tasks",
        arguments: {},
      })) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
      expect(called.result?.isError).toBeFalsy();
      expect(called.result?.content?.[0]?.text).toContain("packaged runtime works");

      expect(banner).toContain("staple mcp ready");
    } finally {
      child.kill("SIGKILL");
    }
  }, PROCESS_TIMEOUT);
});
