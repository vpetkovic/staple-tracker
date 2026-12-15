/**
 * D5 (STA-96) — bare `staple --yes`, the non-interactive onboarding path.
 *
 * The contract, row by row (spec: STA-91 plan, section D5):
 *
 *   | TTY, `--yes`         | no prompts; onboard with `init --yes` defaults;   |
 *   |                      | then start the UI exactly as bare already does    |
 *   | non-TTY, `--yes`     | setup happens; the UI server is REFUSED; the      |
 *   |                      | follow-up commands are printed; exit 0            |
 *   | non-TTY, no `--yes`  | the exit-2 refusal, byte-for-byte unchanged       |
 *   | workspace exists     | `--yes` is a setup no-op; bare behaviour holds    |
 *   | legacy `.tasks`      | migrated, because that is what `init --yes` does  |
 *   | not a Git checkout   | nothing written: non-TTY exit 2; at a terminal    |
 *   |                      | All workspaces opens with the folder to add       |
 *
 * Every repository here is a real Git checkout (`git init`), because a new workspace is
 * only made without asking inside one.
 *
 * The non-TTY rows run the real CLI as a child with piped stdio, the same
 * environment CI is in — the idiom of init-lifecycle.test.ts. The TTY row runs
 * the real CLI under a real pseudo-terminal (`script(1)`), because "a terminal
 * is attached" IS the behaviour under test and faking `isTTY` would test the
 * fake.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CLI_ENTRY,
  TSX_CLI,
  bareEnv,
  diskTree,
  removeDir,
  runCliAt,
  tempDir,
} from "./fixtures/characterize-support.js";
import { BARE_NON_TTY_MESSAGE, BARE_YES_NO_GIT_MESSAGE, BARE_YES_NON_TTY_MESSAGE } from "../src/commands/bare.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

let home: string;
let root: string;

beforeAll(() => {
  home = tempDir("d5-yes-home");
  root = tempDir("d5-yes-root");
});

afterAll(() => {
  removeDir(home);
  removeDir(root);
});

/** A plain folder, in no Git checkout. */
function folder(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A Git checkout: where bare `staple` makes a workspace without asking. */
function repo(name: string): string {
  const dir = folder(name);
  const git = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  expect(git.status, git.stderr).toBe(0);
  return dir;
}

function cli(dir: string, args: string[]) {
  return runCliAt(dir, args, { STAPLE_HOME: home }, 30_000);
}

/** A repository in the legacy `.tasks/tasks.db` layout with real rows — the
 * same construction init-lifecycle.test.ts uses. */
function legacyRepo(name: string, issues: string[]): string {
  const dir = repo(name);
  mkdirSync(join(dir, ".tasks"), { recursive: true });
  const seed = repo(`${name}-seed`);
  expect(cli(seed, ["init", "--slug", name]).status).toBe(0);
  copyFileSync(join(seed, ".staple", "staple.db"), join(dir, ".tasks", "tasks.db"));
  for (const title of issues) {
    expect(cli(dir, ["new", title, "--db", join(dir, ".tasks", "tasks.db")]).status).toBe(0);
  }
  return dir;
}

/** Every issue title, sorted. A workspace always holds the horizons Now and Next beside its own issues. */
function titles(dbPath: string): string[] {
  const db = new DatabaseSync(dbPath);
  try {
    return (db.prepare("SELECT title FROM issues").all() as Array<{ title: string }>)
      .map((r) => r.title)
      .sort();
  } finally {
    db.close();
  }
}

// --------------------------------------------------------- non-TTY + --yes

describe("bare `staple --yes` with no terminal", () => {
  it("performs setup, refuses the server, prints the follow-up commands, exits 0", () => {
    const dir = repo("yes-nontty");
    const result = cli(dir, ["--yes"]);

    expect(result.status).toBe(0);
    expect(result.timedOut).toBe(false); // it neither prompted nor served

    // Setup happened, and the output says where.
    expect(result.stdout).toContain('Created workspace "yes-nontty"');
    expect(result.stdout).toContain(join(dir, ".staple", "staple.db"));
    expect(existsSync(join(dir, ".staple", "staple.db"))).toBe(true);
    expect(existsSync(join(dir, ".staple", "AGENTS.md"))).toBe(true);

    // The server did not: no listening banner, no URL — and the explicit
    // next commands are named instead.
    expect(result.stdout).not.toContain("http://localhost");
    expect(result.stdout).not.toContain("staple ui —");
    expect(result.stdout).toContain(BARE_YES_NON_TTY_MESSAGE);
    expect(result.stdout).toContain("staple open");
    expect(result.stdout).toContain("staple ui");
  }, 40_000);

  it("is a setup no-op on a workspace that already exists", () => {
    const dir = repo("yes-existing");
    expect(cli(dir, ["init"]).status).toBe(0);
    const before = diskTree(dir);

    const result = cli(dir, ["--yes"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Opened workspace "yes-existing"');
    expect(result.stdout).toContain(BARE_YES_NON_TTY_MESSAGE);
    // Nothing new was minted in the repository (mtimes aside, the tree is the tree).
    expect(diskTree(dir)).toEqual(before);
  }, 40_000);

  it("migrates a legacy .tasks repository, exactly like `init --yes`", () => {
    const dir = legacyRepo("yes-legacy", ["carried one", "carried two"]);
    const result = cli(dir, ["--yes"]);

    expect(result.status).toBe(0);
    expect(existsSync(join(dir, ".staple", "staple.db"))).toBe(true);
    expect(titles(join(dir, ".staple", "staple.db"))).toEqual(["Next", "Now", "carried one", "carried two"]);
    // A5's runner semantics, unchanged: moved, not forked, rollback retained.
    expect(existsSync(join(dir, ".tasks", "tasks.db"))).toBe(false);
    expect(existsSync(join(dir, ".staple", "migration.json"))).toBe(true);
    expect(result.stdout).toContain(BARE_YES_NON_TTY_MESSAGE);
  }, 60_000);

  it("still refuses an ambiguous repository — --yes consents to defaults, not to picking a winner", () => {
    const dir = legacyRepo("yes-ambiguous", ["one"]);
    mkdirSync(join(dir, ".staple"), { recursive: true });
    copyFileSync(join(dir, ".tasks", "tasks.db"), join(dir, ".staple", "staple.db"));
    const before = diskTree(dir);

    const result = cli(dir, ["--yes"]);
    expect(result.status).toBe(4);
    expect(result.stderr).toContain("Ambiguous workspace");
    expect(diskTree(dir)).toEqual(before);
  }, 60_000);

  it("rejects anything else on a bare invocation as a usage error", () => {
    const dir = repo("yes-extra");
    const result = cli(dir, ["--yes", "--json"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Unknown option");
    expect(existsSync(join(dir, ".staple"))).toBe(false);
  }, 30_000);
});

// ------------------------------------------------- outside a Git checkout

describe("bare `staple --yes` outside a Git checkout, with no terminal", () => {
  it("writes nothing and exits 2, naming staple init --yes", () => {
    const dir = folder("yes-no-git");
    writeFileSync(join(dir, "notes.txt"), "hello\n");
    const before = diskTree(dir);

    const result = cli(dir, ["--yes"]);
    expect(result.status).toBe(2);
    expect(result.timedOut).toBe(false);
    expect(result.stderr).toContain(BARE_YES_NO_GIT_MESSAGE.split("\n")[0]!);
    expect(result.stderr).toContain("staple init --yes");
    expect(result.stdout).not.toContain("http://localhost");
    expect(diskTree(dir)).toEqual(before);
    expect(existsSync(join(dir, ".staple"))).toBe(false);
  }, 40_000);

  it("still opens a workspace that already exists there", () => {
    const dir = folder("yes-no-git-existing");
    expect(cli(dir, ["init"]).status).toBe(0);
    const result = cli(dir, ["--yes"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Opened workspace "yes-no-git-existing"');
  }, 40_000);

  it("opens the workspace above a subfolder instead of nesting a new one", () => {
    const dir = repo("yes-parent");
    expect(cli(dir, ["init"]).status).toBe(0);
    const sub = join(dir, "packages", "core");
    mkdirSync(sub, { recursive: true });

    const result = cli(sub, ["--yes"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Opened workspace "yes-parent"');
    expect(existsSync(join(sub, ".staple"))).toBe(false);
  }, 40_000);
});

describe("a workspace rooted at the home folder", () => {
  /**
   * A computer can already list a workspace whose database is `~/.staple/staple.db` (an older
   * `staple init` run in the home folder). It keeps opening from there, but it must not claim
   * every folder beneath the home folder: a new repository there is its own workspace.
   */
  it("opens from the home folder, and does not capture a new repository or a plain folder beneath it", () => {
    const fakeHome = folder("fake-home");
    const seed = repo("fake-home-seed");
    expect(cli(seed, ["init", "--slug", "homews"]).status).toBe(0);
    renameSync(join(seed, ".staple"), join(fakeHome, ".staple"));
    const asHome = (dir: string, args: string[]) => runCliAt(dir, args, { STAPLE_HOME: home, HOME: fakeHome }, 30_000);
    // Any command from the home folder records the workspace at its new place, as it always has.
    expect(asHome(fakeHome, ["ls"]).status).toBe(0);

    const opened = asHome(fakeHome, ["--yes"]);
    expect(opened.status).toBe(0);
    expect(opened.stdout).toContain('Opened workspace "homews"');

    const newRepo = join(fakeHome, "code", "brand-new");
    mkdirSync(newRepo, { recursive: true });
    expect(spawnSync("git", ["init", "-q"], { cwd: newRepo }).status).toBe(0);
    const created = asHome(newRepo, ["--yes"]);
    expect(created.status).toBe(0);
    expect(created.stdout).toContain('Created workspace "brand-new"');
    expect(existsSync(join(newRepo, ".staple", "staple.db"))).toBe(true);

    const plain = join(fakeHome, "notes");
    mkdirSync(plain, { recursive: true });
    const refused = asHome(plain, ["--yes"]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain(BARE_YES_NO_GIT_MESSAGE.split("\n")[0]!);
    expect(refused.stdout).not.toContain("homews");
  }, 60_000);
});

// ------------------------------------------------- non-TTY refusal, unchanged

describe("bare `staple` without --yes and without a terminal (pinned unchanged)", () => {
  /** The D2 drill and init-lifecycle.test.ts pin this too; this assertion is the
   * D5-side proof that adding `--yes` did not move a byte of the refusal. */
  it("exits 2 with the exact refusal, mutating nothing", () => {
    const dir = repo("refusal-unchanged");
    writeFileSync(join(dir, "README.md"), "hello\n");
    const before = diskTree(dir);

    const result = cli(dir, []);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(BARE_NON_TTY_MESSAGE);
    expect(result.stderr).toContain("staple init --yes");
    expect(result.stderr).toContain("staple open");
    expect(result.stderr).toContain("staple help");
    expect(result.timedOut).toBe(false);
    expect(diskTree(dir)).toEqual(before);
    expect(existsSync(join(dir, ".staple"))).toBe(false);
  }, 40_000);
});

// -------------------------------------------------------------- TTY + --yes

/**
 * Run the CLI under a real pseudo-terminal via `script(1)`, so both stdin and
 * stdout are TTYs inside the child — the actual condition `isInteractive()`
 * probes. BSD (macOS) and util-linux spell the invocation differently.
 */
function spawnUnderPty(cwd: string, env: Record<string, string>, cliArgs: string[]) {
  const inner = [process.execPath, ...cliNodeArgs(cliArgs)];
  const args =
    process.platform === "darwin"
      ? ["-q", "/dev/null", ...inner]
      : ["-qec", inner.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" "), "/dev/null"];
  // stdin is "ignore", not a pipe: macOS `script` tcgetattr()s its stdin and
  // dies on a socketpair. The child's OWN stdin/stdout are the pty either way,
  // which is what `isInteractive()` probes.
  const child = spawn("script", args, {
    cwd,
    env: bareEnv(env),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (chunk) => (out += String(chunk)));
  child.stderr.on("data", (chunk) => (out += String(chunk)));
  let exited = false;
  child.on("exit", () => (exited = true));
  const waitFor = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return predicate();
  };
  return {
    output: () => out,
    waitForOutput: (needle: string, timeoutMs = 60_000) =>
      waitFor(() => out.includes(needle), timeoutMs),
    waitForExit: (timeoutMs = 15_000) => waitFor(() => exited, timeoutMs),
    /** Signal the whole group; the pty master closing HUPs the server child. */
    kill: (signal: NodeJS.Signals = "SIGTERM") => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, signal);
      } catch {
        // already gone
      }
    },
  };
}

describe("bare `staple` at a terminal, outside a Git checkout", () => {
  it("writes nothing and opens All workspaces with this folder as the one to add", async () => {
    const dir = folder("tty-no-git");
    const ttyHome = tempDir("bare-tty-nogit-home");
    expect(runCliAt(dir, ["config", "set", "browser", "never"], { STAPLE_HOME: ttyHome }).status).toBe(0);
    const before = diskTree(dir);

    const pty = spawnUnderPty(dir, { STAPLE_HOME: ttyHome }, []);
    try {
      expect(await pty.waitForOutput("staple ui — all workspaces at http://localhost:")).toBe(true);
      expect(await pty.waitForOutput("(browser on this machine")).toBe(true);
      expect(pty.output()).toContain("is not in a Git checkout, so staple made no workspace here.");
      expect(pty.output()).toContain("with this folder as the one to add");
      expect(pty.output()).toMatch(
        new RegExp(`staple ui — all workspaces at http://localhost:\\d+/\\?add=${encodeURIComponent(dir).replace(/[.]/g, "\\.")}\\r?\\n`),
      );
      expect(pty.output()).not.toContain("Created workspace");
      expect(existsSync(join(dir, ".staple"))).toBe(false);
      expect(diskTree(dir)).toEqual(before);
      pty.kill("SIGTERM");
      await pty.waitForExit();
    } finally {
      pty.kill("SIGKILL");
      removeDir(ttyHome);
    }
  }, 120_000);

  it("refuses the home folder even then, and opens All workspaces with nothing to add", async () => {
    const home = process.env.HOME!;
    const ttyHome = tempDir("bare-tty-home-home");
    expect(runCliAt(home, ["config", "set", "browser", "never"], { STAPLE_HOME: ttyHome }).status).toBe(0);

    const pty = spawnUnderPty(home, { STAPLE_HOME: ttyHome, HOME: home }, []);
    try {
      expect(await pty.waitForOutput("staple ui — all workspaces at http://localhost:")).toBe(true);
      expect(await pty.waitForOutput("(browser on this machine")).toBe(true);
      expect(pty.output()).toContain("Refusing to create a workspace at");
      expect(pty.output()).toMatch(/staple ui — all workspaces at http:\/\/localhost:\d+\/\r?\n/);
      expect(existsSync(join(home, ".staple", "staple.db"))).toBe(false);
      pty.kill("SIGTERM");
      await pty.waitForExit();
    } finally {
      pty.kill("SIGKILL");
      removeDir(ttyHome);
    }
  }, 120_000);
});

describe("bare `staple --yes` at a terminal", () => {
  it("skips every prompt, onboards with defaults, and starts the UI", async () => {
    const dir = repo("yes-tty");
    const ttyHome = tempDir("d5-yes-tty-home");
    // A pty on macOS always reports a display; pin the browser off so the test
    // never launches a real one.
    expect(runCliAt(dir, ["config", "set", "browser", "never"], { STAPLE_HOME: ttyHome }).status).toBe(0);

    const pty = spawnUnderPty(dir, { STAPLE_HOME: ttyHome }, ["--yes"]);
    try {
      // Onboarded…
      expect(await pty.waitForOutput('Created workspace "yes-tty"')).toBe(true);
      // …and then the server, which non-TTY --yes must never reach: every workspace, opening on this one.
      expect(await pty.waitForOutput("http://localhost")).toBe(true);
      expect(await pty.waitForOutput("?ws=yes-tty")).toBe(true);
      expect(pty.output()).toContain("staple ui — all workspaces at http://localhost:");

      // No question was ever printed: --yes at a terminal is silent consent.
      expect(pty.output()).not.toContain("[Y/n]");
      expect(pty.output()).not.toContain("[y/N]");
      expect(pty.output()).not.toContain("Move it now?");

      expect(existsSync(join(dir, ".staple", "staple.db"))).toBe(true);

      pty.kill("SIGTERM");
      await pty.waitForExit();
    } finally {
      pty.kill("SIGKILL");
      removeDir(ttyHome);
    }
  }, 120_000);

  it("migrates a legacy repository without asking — the default the prompt would offer", async () => {
    const dir = legacyRepo("yes-tty-legacy", ["kept across"]);
    const ttyHome = tempDir("d5-yes-ttyleg-home");
    expect(runCliAt(dir, ["config", "set", "browser", "never"], { STAPLE_HOME: ttyHome }).status).toBe(0);

    const pty = spawnUnderPty(dir, { STAPLE_HOME: ttyHome }, ["--yes"]);
    try {
      expect(await pty.waitForOutput("http://localhost")).toBe(true);
      expect(pty.output()).toContain("Migrated this repository's state");
      expect(pty.output()).not.toContain("Move it now?");
      expect(titles(join(dir, ".staple", "staple.db"))).toEqual(["Next", "Now", "kept across"]);
      pty.kill("SIGTERM");
      await pty.waitForExit();
    } finally {
      pty.kill("SIGKILL");
      removeDir(ttyHome);
    }
  }, 120_000);
});
