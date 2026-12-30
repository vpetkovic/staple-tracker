/**
 * Regression tests for the fast-path `help` / `--help` / `-h` handler in
 * `src/package/staple.ts` and compile-cache support in the installed launcher.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HELP } from "../src/cli-help.js";
import { installLauncher } from "../src/install/launcher.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

describe("fast-path CLI help parity", () => {
  it("matches src/cli.ts help output byte-for-byte for --help, -h, and help", async () => {
    const work = tempDir("help-parity");
    try {
      const env = bareEnv({ STAPLE_HOME: join(work, "home") });
      const stapleMjs = join(testPackageDir(), "staple.mjs");

      const fromCli = await spawnAsync(process.execPath, cliNodeArgs(["help"]), {
        cwd: work,
        env,
        encoding: "utf8",
      });
      expect(fromCli.status, fromCli.stderr).toBe(0);
      expect(fromCli.stdout).toBe(`${HELP}\n`);

      for (const flag of ["--help", "-h", "help"]) {
        const res = await spawnAsync(process.execPath, [stapleMjs, flag], {
          cwd: work,
          env,
          encoding: "utf8",
        });
        expect(res.status, `${flag}: ${res.stderr}`).toBe(0);
        expect(res.stdout, flag).toBe(fromCli.stdout);
      }

      // Global-flag + --help falls through to cli.ts and matches too.
      const withGlobal = await spawnAsync(process.execPath, [stapleMjs, "--json", "--help"], {
        cwd: work,
        env,
        encoding: "utf8",
      });
      expect(withGlobal.status, withGlobal.stderr).toBe(0);
      expect(withGlobal.stdout).toBe(fromCli.stdout);

      // Subcommand help (`staple ls --help`) still works via cli.ts lazy import.
      const subHelp = await spawnAsync(process.execPath, [stapleMjs, "ls", "--help"], {
        cwd: work,
        env,
        encoding: "utf8",
      });
      expect(subHelp.status, subHelp.stderr).toBe(0);
      expect(subHelp.stdout).toContain("staple ls");
    } finally {
      removeDir(work);
    }
  });

  it("emits Node V8 compile-cache opt-in in the installed launcher", () => {
    const scratch = tempDir("launcher-cache");
    try {
      const installed = installLauncher({ binDir: join(scratch, "bin"), platform: "linux" });
      const source = readFileSync(installed.path, "utf8");
      expect(source).toContain("enableCompileCache");
    } finally {
      removeDir(scratch);
    }
  });
});
