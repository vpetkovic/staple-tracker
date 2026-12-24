/**
 * A8 (STA-38) — the launcher itself: where it goes, what it contains, and the
 * one duplication in it that has to be kept honest.
 *
 * The launcher cannot import `src/config/home.ts`, because it runs before any
 * staple code is loaded and its whole job is to find the code to load. So it
 * re-implements the home-resolution ORDER from plan §2. That duplication is
 * bounded and deliberate, but duplication that nothing checks is duplication
 * that drifts — these tests execute the emitted launcher against each rung of
 * the ladder and compare it to what `src/config/home.ts` answers.
 *
 * The Windows lane also runs the installed .cmd shim through cmd.exe.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LAUNCHER_MARKER,
  RESTART_EXIT_CODE,
  defaultBinDir,
  detectLauncherVersion,
  installLauncher,
  installRuntime,
  isManagedLauncher,
  launcherPath,
  launcherSignals,
  resolveLauncherHome,
  verifyLauncherTarget,
} from "../src/install/index.js";
import { resolveHome, writeBootstrapLocator } from "../src/config/index.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { writeFakePayload } from "./fixtures/install-support.js";

let scratch: string;
let home: string;
let binDir: string;

beforeEach(() => {
  scratch = tempDir("install-launcher");
  home = join(scratch, "home");
  binDir = join(scratch, "bin");
});

afterEach(() => {
  removeDir(scratch);
});

describe("launcher location per platform (plan §2)", () => {
  it("POSIX: ~/.local/bin/staple", () => {
    const dir = defaultBinDir({ platform: "linux", home: "/home/dev", env: {} });
    expect(dir).toBe("/home/dev/.local/bin");
    expect(launcherPath(dir, { platform: "linux" })).toBe("/home/dev/.local/bin/staple");
  });

  it("macOS: ~/.local/bin/staple", () => {
    expect(defaultBinDir({ platform: "darwin", home: "/Users/dev", env: {} })).toBe(
      "/Users/dev/.local/bin",
    );
  });

  it("Windows: %LOCALAPPDATA%\\Staple\\bin\\staple.cmd", () => {
    const dir = defaultBinDir({
      platform: "win32",
      home: "C:\\Users\\dev",
      env: { LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local" },
    });
    expect(dir).toBe("C:\\Users\\dev\\AppData\\Local\\Staple\\bin");
    expect(launcherPath(dir, { platform: "win32" })).toContain("staple.cmd");
  });

  it("Windows: falls back to AppData\\Local when LOCALAPPDATA is unset or empty", () => {
    for (const env of [{}, { LOCALAPPDATA: "" }]) {
      expect(defaultBinDir({ platform: "win32", home: "C:\\Users\\dev", env })).toBe(
        "C:\\Users\\dev\\AppData\\Local\\Staple\\bin",
      );
    }
  });

  it("Windows writes a .cmd shim beside the ESM resolver it runs", () => {
    const result = installLauncher({ binDir, platform: "win32" });

    expect(result.path).toBe(join(binDir, "staple.cmd"));
    expect(result.modulePath).toBe(join(binDir, "staple-launcher.mjs"));
    // `.cmd` cannot host ESM, so the pair is the only workable shape.
    const cmd = readFileSync(result.path, "utf8");
    expect(cmd).toContain('node "%~dp0staple-launcher.mjs" %*');
    expect(cmd).toContain(LAUNCHER_MARKER);
    expect(readFileSync(result.modulePath!, "utf8")).toContain("#!/usr/bin/env node");
  });

  it("portable update: a Windows shim without its resolver cannot launch an update", () => {
    const options = { binDir, home, env: { STAPLE_HOME: home }, platform: "win32" as const };
    installRuntime({ ...options, from: writeFakePayload(join(scratch, "payload"), "1.0.0") });
    const { path, modulePath } = installLauncher(options);
    expect(detectLauncherVersion(path)).toBe("v2");
    rmSync(modulePath!);
    expect(detectLauncherVersion(path)).toBeNull();
    expect(verifyLauncherTarget(options).ok).toBe(false);
    installLauncher(options);
    expect(verifyLauncherTarget(options).ok).toBe(true);
    writeFileSync(modulePath!, "// user-owned file");
    expect(() => installLauncher(options)).toThrow(/not written by staple/);
    expect(readFileSync(modulePath!, "utf8")).toBe("// user-owned file");
  });

  it("POSIX writes one executable file and no sidecar", () => {
    const result = installLauncher({ binDir, platform: "linux" });

    expect(result.path).toBe(join(binDir, "staple"));
    expect(result.modulePath).toBeNull();
    expect(statSync(result.path).mode & 0o777).toBe(0o755);
  });
});

describe("the launcher contains no absolute path into the home", () => {
  it("is byte-identical regardless of which home it was installed for", () => {
    const a = join(scratch, "home-a");
    const b = join(scratch, "home-b");
    const payload = writeFakePayload(join(scratch, "p"), "1.0.0");
    installRuntime({ home: a, binDir: join(scratch, "bin-a"), from: payload });
    installRuntime({ home: b, binDir: join(scratch, "bin-b"), from: payload });

    // Plan §2: "The launcher path itself does not move." It can only stay put
    // across a home move because it names no home.
    expect(readFileSync(join(scratch, "bin-a", "staple"), "utf8")).toBe(
      readFileSync(join(scratch, "bin-b", "staple"), "utf8"),
    );
  });

  it("mentions neither a home nor a version anywhere in its body", () => {
    installRuntime({ home, binDir, from: writeFakePayload(join(scratch, "p"), "1.2.3") });
    const body = readFileSync(join(binDir, "staple"), "utf8");

    expect(body).not.toContain(home);
    expect(body).not.toContain("1.2.3");
    expect(body).not.toContain("versions/");
  });
});

describe("the launcher's home resolution matches src/config/home.ts", () => {
  it("STAPLE_HOME > locator > ~/.staple, proven by executing the launcher", () => {
    // A runtime in each candidate home, each reporting a distinguishable
    // version, so the version the launcher prints names the home it chose.
    const envHome = join(scratch, "env-home");
    const locatorHome = join(scratch, "locator-home");
    const userHome = join(scratch, "user");
    const defaultHome = join(userHome, ".staple");

    installRuntime({ home: envHome, binDir, from: writeFakePayload(join(scratch, "p-env"), "1.0.0") });
    installRuntime({ home: locatorHome, binDir, from: writeFakePayload(join(scratch, "p-loc"), "2.0.0") });
    installRuntime({ home: defaultHome, binDir, from: writeFakePayload(join(scratch, "p-def"), "3.0.0") });

    const macLocator = join(userHome, "Library", "Application Support", "Staple", "bootstrap.json");
    const linuxLocator = join(userHome, ".config", "staple", "bootstrap.json");

    const run = (env: NodeJS.ProcessEnv) =>
      spawnSync(join(binDir, "staple"), ["--version"], {
        encoding: "utf8",
        env: { ...process.env, HOME: userHome, XDG_CONFIG_HOME: "", ...env },
      }).stdout.trim();

    // Rung 3: nothing set, no locator on disk.
    expect(run({ STAPLE_HOME: "" })).toBe("3.0.0");

    // Rung 2: a locator appears.
    writeBootstrapLocator(macLocator, locatorHome);
    writeBootstrapLocator(linuxLocator, locatorHome);
    expect(run({ STAPLE_HOME: "" })).toBe("2.0.0");

    // Rung 1: STAPLE_HOME outranks the locator.
    expect(run({ STAPLE_HOME: envHome })).toBe("1.0.0");
  });

  it("resolveLauncherHome agrees with resolveHome() on the same inputs", () => {
    const locatorPath = join(scratch, "locator", "bootstrap.json");
    writeBootstrapLocator(locatorPath, home);

    // env rung
    expect(resolveLauncherHome({ env: { STAPLE_HOME: home }, locatorPath })).toEqual({
      home,
      source: "env",
    });
    // locator rung
    expect(resolveLauncherHome({ env: {}, locatorPath })).toEqual({ home, source: "locator" });

    // And the config module, driven through its own env, lands on the same path.
    const saved = process.env.STAPLE_HOME;
    try {
      process.env.STAPLE_HOME = home;
      expect(resolveHome()).toEqual({ path: home, source: "env" });
    } finally {
      if (saved === undefined) delete process.env.STAPLE_HOME;
      else process.env.STAPLE_HOME = saved;
    }
  });

  it("treats an empty STAPLE_HOME as unset, exactly as the config resolver does", () => {
    const locatorPath = join(scratch, "locator", "bootstrap.json");
    writeBootstrapLocator(locatorPath, home);
    expect(resolveLauncherHome({ env: { STAPLE_HOME: "" }, locatorPath }).source).toBe("locator");
  });
});

describe("ownership and verification", () => {
  it("recognises only launchers it wrote", () => {
    installLauncher({ binDir, platform: "linux" });
    expect(isManagedLauncher(join(binDir, "staple"))).toBe(true);
    expect(isManagedLauncher(join(binDir, "nothing-here"))).toBe(false);
  });

  it("tells v1 from v2 and refreshes a v1 launcher in place", () => {
    const path = join(binDir, "staple");
    mkdirSync(binDir, { recursive: true });
    expect(detectLauncherVersion(path)).toBeNull();
    writeFileSync(path, "#!/bin/sh\necho mine\n");
    expect(detectLauncherVersion(path)).toBeNull();
    writeFileSync(path, "#!/usr/bin/env node\n// staple-launcher/v1 — managed by `staple install`.\n");
    expect(detectLauncherVersion(path)).toBe("v1");
    expect(isManagedLauncher(path)).toBe(true);
    expect(installLauncher({ binDir, platform: "linux" }).refreshed).toBe(true);
    expect(detectLauncherVersion(path)).toBe("v2");
    // A runtime from before v2, which someone may roll back to, looks for the v1 marker only.
    expect(readFileSync(path, "utf8")).toContain("staple-launcher/v1");
  });

  it("refreshing an existing managed launcher is idempotent", () => {
    const first = installLauncher({ binDir, platform: "linux" });
    expect(first.created).toBe(true);
    const bytes = readFileSync(first.path, "utf8");

    const second = installLauncher({ binDir, platform: "linux" });
    expect(second.created).toBe(false);
    expect(second.refreshed).toBe(true);
    expect(readFileSync(second.path, "utf8")).toBe(bytes);
  });

  it("reports a launcher that resolves a different home than the one installed into", () => {
    installRuntime({ home, binDir, from: writeFakePayload(join(scratch, "p"), "1.0.0") });

    const elsewhere = join(scratch, "elsewhere");
    const verification = verifyLauncherTarget({
      binDir,
      expectHome: home,
      env: { STAPLE_HOME: elsewhere },
    });

    expect(verification.ok).toBe(false);
    expect(verification.home).toBe(elsewhere);
    expect(verification.problems.join("\n")).toMatch(/resolves the home to .*elsewhere/);
  });

  it("reports a missing launcher without throwing", () => {
    mkdirSync(binDir, { recursive: true });
    const verification = verifyLauncherTarget({ binDir, expectHome: home });

    expect(verification.present).toBe(false);
    expect(verification.ok).toBe(false);
    expect(verification.target).toBeNull();
  });

  it("never emits a privilege escalator into the launcher", () => {
    // The launcher runs on every single `staple` invocation. A sudo in here
    // would be the single worst line in the product.
    installLauncher({ binDir, platform: "linux" });
    installLauncher({ binDir: join(scratch, "win"), platform: "win32" });

    for (const path of [
      join(binDir, "staple"),
      join(scratch, "win", "staple.cmd"),
      join(scratch, "win", "staple-launcher.mjs"),
    ]) {
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path, "utf8")).not.toMatch(/\bsudo\b|\bdoas\b|\bpkexec\b|runas/i);
    }
  });
});

describe("what the launcher does with signals (STA-255)", () => {
  /**
   * The POSIX behaviour is proven end to end in install-real-package.test.ts.
   * The second case proves the emitted launcher is driven by the signal table.
   */
  it("forwards SIGINT on POSIX but never on Windows, where a console Ctrl-C already reaches the runtime", () => {
    const listen = ["SIGINT", "SIGTERM", "SIGHUP"];
    expect(launcherSignals("win32")).toEqual({ listen, forward: ["SIGTERM", "SIGHUP"], reraise: false });
    expect(launcherSignals("linux")).toEqual({ listen, forward: listen, reraise: true });
    expect(launcherSignals("darwin")).toEqual(launcherSignals("linux"));
  });

  it("emits that table into the launcher, for both platforms, whichever one installs it", () => {
    const table =
      `process.platform === "win32" ? ${JSON.stringify(launcherSignals("win32"))} : ` +
      `${JSON.stringify(launcherSignals("linux"))};`;
    installLauncher({ binDir, platform: "linux" });
    installLauncher({ binDir: join(scratch, "win"), platform: "win32" });
    expect(readFileSync(join(binDir, "staple"), "utf8")).toContain(table);
    expect(readFileSync(join(scratch, "win", "staple-launcher.mjs"), "utf8")).toContain(table);
  });

  it("re-raises SIGINT on POSIX even when an abort-and-drain command exits without calling process.exit()", async () => {
    if (process.platform === "win32") return;
    const payloadDir = writeFakePayload(join(scratch, "drain-payload"), "1.0.0");
    const entry = join(payloadDir, "staple.mjs");
    writeFileSync(
      entry,
      [
        "#!/usr/bin/env node",
        'const timer = setInterval(() => {}, 1000);',
        'process.on("SIGINT", () => {',
        '  clearInterval(timer);',
        '  process.stderr.write("drained\\n");',
        '});',
        'process.stdout.write("READY\\n");',
        "",
      ].join("\n"),
    );
    chmodSync(entry, 0o755);
    installRuntime({ home, binDir, from: payloadDir });

    const child = spawn(join(binDir, "staple"), [], {
      env: { ...process.env, STAPLE_HOME: home },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) =>
      child.on("exit", (code, signal) => resolveExit({ code, signal })),
    );
    const deadline = Date.now() + 10_000;
    while (!stdout.includes("READY") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(stdout).toContain("READY");
    child.kill("SIGINT");
    const outcome = await Promise.race([
      exited,
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 10_000)),
    ]);
    expect(outcome).toEqual({ code: null, signal: "SIGINT" });
    expect(stderr).toContain("drained");
  });
});

describe("running a server under the launcher", () => {
  interface Run {
    version: string;
    args: string[];
    pid: number;
    parent: number;
    launcher: string | null;
    restarted: string | null;
  }

  /** A runtime that notes how it was started, then does `then`. */
  function runtime(version: string, then: string): void {
    const dir = writeFakePayload(join(scratch, `payload-${version}`), version);
    writeFileSync(
      join(dir, "staple.mjs"),
      [
        "#!/usr/bin/env node",
        'import { appendFileSync, copyFileSync } from "node:fs";',
        `const log = ${JSON.stringify(join(scratch, "runs.jsonl"))};`,
        `const select = (version) => copyFileSync(${JSON.stringify(scratch)} + "/current-" + version + ".json", ${JSON.stringify(join(home, "runtime", "current.json"))});`,
        `appendFileSync(log, JSON.stringify({ version: ${JSON.stringify(version)}, args: process.argv.slice(2), pid: process.pid, parent: process.ppid,`,
        "  launcher: process.env.STAPLE_LAUNCHER ?? null, restarted: process.env.STAPLE_UPDATE_RESTART ?? null }) + \"\\n\");",
        then,
        "",
      ].join("\n"),
    );
    installRuntime({ home, binDir, from: dir });
    copyFileSync(join(home, "runtime", "current.json"), join(scratch, `current-${version}.json`));
  }

  function select(version: string): void {
    copyFileSync(join(scratch, `current-${version}.json`), join(home, "runtime", "current.json"));
  }

  function runs(): Run[] {
    const log = join(scratch, "runs.jsonl");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Run) : [];
  }

  function launch(args: string[], env: NodeJS.ProcessEnv = {}) {
    return spawnSync(join(binDir, "staple"), args, {
      encoding: "utf8",
      timeout: 15_000,
      env: { ...process.env, STAPLE_HOME: home, ...env },
    });
  }

  it.each<[string, string[], NodeJS.ProcessEnv, boolean]>([
    ["a command", ["ls"], {}, false],
    ["a command after global flags", ["--ws", "open", "--json", "ls"], {}, false],
    ["the MCP server", ["mcp"], {}, false],
    ["help for open", ["open", "--help"], {}, false],
    ["a command run by a supervised server", ["ls"], { STAPLE_LAUNCHER: "2", STAPLE_UPDATE_RESTART: "1" }, false],
    ["open", ["open", "--port", "0"], {}, true],
    ["ui", ["ui"], {}, true],
    ["open after --ws", ["--ws", "foo", "open"], {}, true],
    ["ui after --db= and --json", ["--db=x", "--json", "ui"], {}, true],
    ["open after --agent", ["--agent", "me", "open"], {}, true],
    ["open run by a supervised server", ["open"], { STAPLE_LAUNCHER: "2", STAPLE_UPDATE_RESTART: "1" }, true],
    ["anything with STAPLE_SUPERVISE=1", ["mcp"], { STAPLE_SUPERVISE: "1" }, true],
  ])("%s: %j", (_name, args, env, supervised) => {
    runtime("1.0.0", "");
    const { status, pid, stderr } = launch(args, env);
    expect(status, stderr).toBe(0);
    const [run] = runs();
    expect(run).toMatchObject({ args, launcher: supervised ? "2" : null, restarted: null });
    expect(run!.pid === pid).toBe(!supervised);
    expect(run!.parent === pid).toBe(supervised);
  });

  it("portable update: starts the newly selected runtime under the same pid on exit 75", () => {
    binDir = join(scratch, "bin with spaces");
    runtime("2.0.0", "process.exit(3);");
    runtime("1.0.0", `select("2.0.0"); process.exit(${RESTART_EXIT_CODE});`);
    const args = ["--ws", "foo", "open", "--port", "4400"];
    // The exit code of a runtime that fails with no rollback in sight comes through.
    const env = { STAPLE_UPDATE_ROLLBACK_WINDOW_MS: "200" };
    const result = process.platform === "win32"
      ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "staple.cmd", ...args], {
          cwd: binDir, encoding: "utf8", timeout: 15_000, env: { ...process.env, STAPLE_HOME: home, ...env },
        })
      : launch(args, env);
    expect(result.status, result.stderr).toBe(3);
    const calls = runs();
    // cmd.exe stays above the Node supervisor throughout the restart.
    const pid = process.platform === "win32" ? calls[0]!.parent : result.pid;
    expect(pid).toBeGreaterThan(0);
    expect(calls[0]!.pid).not.toBe(calls[1]!.pid);
    expect(calls).toMatchObject([
      { version: "1.0.0", args, parent: pid, launcher: "2", restarted: null },
      { version: "2.0.0", args, parent: pid, launcher: "2", restarted: "1" },
    ]);
  });

  it("does not restart a short-lived command that exits 75", () => {
    runtime("1.0.0", `process.exit(${RESTART_EXIT_CODE});`);
    expect(launch(["ls"]).status).toBe(RESTART_EXIT_CODE);
    expect(runs()).toHaveLength(1);
  });

  it("gives up on a runtime that keeps asking to be restarted", () => {
    runtime("1.0.0", `process.exit(${RESTART_EXIT_CODE});`);
    const { status, stderr } = launch(["open"]);
    expect(status).toBe(70);
    expect(stderr).toContain("staple install status");
    expect(runs()).toHaveLength(6);
  });

  it.each([
    ["crashes", "process.exit(1);"],
    ["hangs", 'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000);'],
  ])("goes back to the previous runtime under the same pid when the new one %s and is rolled back", async (_how, then) => {
    runtime("2.0.0", then);
    runtime("1.0.0", `if (process.env.STAPLE_UPDATE_RESTART) process.exit(0); select("2.0.0"); process.exit(${RESTART_EXIT_CODE});`);
    const child = spawn(join(binDir, "staple"), ["open"], { env: { ...process.env, STAPLE_HOME: home }, stdio: "ignore" });
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    try {
      const deadline = Date.now() + 10_000;
      while (runs().length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      // The updater notices only now; until then the launcher holds on.
      await new Promise((r) => setTimeout(r, 300));
      expect(child.exitCode).toBeNull();
      select("1.0.0");
      expect(await exited).toBe(0);
      expect(runs()).toMatchObject(["1.0.0", "2.0.0", "1.0.0"].map((version) => ({ version, parent: child.pid })));
    } finally {
      child.kill("SIGKILL");
    }
  });
});
