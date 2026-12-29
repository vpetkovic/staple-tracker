import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { bareEnv } from "./fixtures/characterize-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import * as prompts from "../src/onboarding/prompts.js";
import { runPluginsCommand } from "../src/commands/plugins.js";

let dir: string, home: string, db: string, source: string;
const fixtures = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"));
const id = "acme.tools";
const ws = ["--ws", "demo"];
function cli(args: string[], input?: string) {
  return spawnSync(process.execPath, cliNodeArgs(["plugins", ...args, "--db", db]), {
    cwd: dir, input, encoding: "utf8", timeout: 10000,
    env: bareEnv({ STAPLE_HOME: home, HOME: home, EXAMPLE_TOKEN: "example-only" }),
  });
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "approval-"));
  home = join(dir, "home");
  vi.stubEnv("STAPLE_HOME", home);
  vi.stubEnv("EXAMPLE_TOKEN", "example-only");
  mkdirSync(join(dir, ".staple"));
  const workspace = initWorkspace({ dir, slug: "demo" });
  db = workspace.dbPath;
  workspace.store.db.close();
  source = join(dir, "source");
  mkdirSync(source);
  writeFileSync(join(source, "main.mjs"), 'throw Error("must not execute")');
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify({ ...fixtures[0].input,
    config: [{ key: "credential", label: "Key", type: "envVar" }, { key: "limit", label: "Limit", type: "number" }] }));
  await installPlugin(source, { home, confirm: () => true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
it("previews configuration and requested grants, requiring an explicit policy with --yes", () => {
  const args = ["enable", id, ...ws, "--set", "credential=EXAMPLE_TOKEN", "--set", "limit=2"];
  const preview = cli(args);
  expect(preview.status).toBe(2);
  for (const text of ["does not sandbox", "task.read", "Read the title", "EXAMPLE_TOKEN", "demo", "SHA-256", "--yes", source])
    expect(preview.stderr).toContain(text);
  expect(preview.stderr).not.toContain("example-only");
  const refusal = cli([...args, "--yes"]);
  expect(refusal.status).toBe(2);
  for (const flag of ["--grant", "--grant-requested", "--no-grants"]) expect(refusal.stderr).toContain(flag);
  expect(cli([...args, "--yes", "--no-grants", "--grant-requested"]).status).toBe(2);
  expect(cli([...args, "--yes", "--no-grants"]).status).toBe(0);
  const info = () => JSON.parse(cli(["info", id, ...ws, "--json"]).stdout).activation;
  expect(info()).toMatchObject({ state: "enabled", config: { limit: 2, credential: "EXAMPLE_TOKEN" }, grants: [] });
  const grant = ["grants", id, ...ws, "--grant", "task.read"];
  expect(cli(grant).stderr).toContain("does not sandbox");
  expect(cli([...grant, "--yes"]).status).toBe(0);
  expect(cli(["grants", id, ...ws]).stdout).toContain("task.read");
  expect(info().grants).toEqual(["task.read"]);
  expect(cli(["grants", id, ...ws, "--revoke", "task.read", "--yes"]).status).toBe(0);
  expect(info().grants).toEqual([]);
  expect(cli(["disable", id, ...ws]).status).toBe(0);
  expect(info().state).toBe("not enabled");
}, 20000);
it("reads configuration files and stdin, leaving no credential value in output or local files", () => {
  const config = join(dir, "config.json");
  writeFileSync(config, '{"limit":7}');
  expect(cli(["enable", id, ...ws, "--grant-requested", "--yes", "--config", config]).status).toBe(0);
  const args = ["configure", id, ...ws, "--config", "-"];
  expect(cli(args, '{"limit":9}').stderr).toContain("does not sandbox");
  expect(cli([...args, "--yes"], '{"limit":9}').status).toBe(0);
  const fake = "ghp_" + "Q".repeat(40);
  for (const run of [cli([...args, "--yes", "--json"], JSON.stringify({ credential: fake })),
    cli(["configure", id, ...ws, "--set", "credential=" + fake, "--yes"])]) {
    expect(run.status).toBe(2);
    expect(run.stderr + run.stdout).not.toContain(fake);
  }
  expect(cli(["info", id, ...ws]).stdout).toContain("limit = 9");
  for (const file of readdirSync(home, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) expect(readFileSync(join(file.parentPath, file.name)).includes(fake)).toBe(false);
  }
}, 15000);
it("defaults the interactive approval prompt to no", async () => {
  vi.spyOn(prompts, "isInteractive").mockReturnValue(true);
  const ask = vi.spyOn(prompts, "confirm").mockReturnValue(false);
  const print = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  const tty = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });
  try {
    await runPluginsCommand(["enable", id, ...ws, "--grant-requested", "--db", db]);
    expect(ask).toHaveBeenCalledWith(expect.stringMatching(/Enable/), { default: false });
    expect(print).toHaveBeenCalledWith(expect.stringContaining("does not sandbox"));
    expect(existsSync(join(home, "plugins", "activation"))).toBe(false);
  } finally {
    if (tty) Object.defineProperty(process.stderr, "isTTY", tty);
    else Reflect.deleteProperty(process.stderr, "isTTY");
  }
});
it("names the right scope and gives providers no host methods", async () => {
  const provider = "acme.cards";
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify({ ...fixtures[1].input, id: provider, capabilities: [],
    contributes: { providers: fixtures[1].input.contributes.providers } }));
  await installPlugin(source, { home, confirm: () => true });
  expect(cli(["enable", id]).stderr).toContain("--ws");
  expect(cli(["enable", provider, ...ws]).stderr).toContain("staple plugins enable acme.cards");
  expect(cli(["enable", provider]).stderr).toContain("does not sandbox");
  expect(cli(["enable", provider, "--grant", "task.read", "--yes"]).status).toBe(2);
  expect(cli(["enable", provider, "--yes"]).status).toBe(0);
  expect(cli(["info", provider]).stdout).toContain("enabled");
  expect(cli(["grants", provider]).stdout).toContain("none");
  expect(cli(["disable", provider]).status).toBe(0);
}, 15000);
it("never echoes an unrecognized credential even if it resembles a variable name", () => {
  const candidate = "ExamplePersonalValue_ABC123";
  const result = cli(["enable", id, ...ws, "--set", "credential=" + candidate, "--no-grants", "--yes", "--json"]);
  expect(result.status).toBe(2);
  expect((result.stdout + result.stderr).includes(candidate)).toBe(false);
  expect(existsSync(join(home, "plugins", "activation"))).toBe(false);
});
it("never reports a workspace plugin as disabled at the wrong scope", () => {
  expect(cli(["enable", id, ...ws, "--yes", "--grant-requested"]).status).toBe(0);
  const wrong = cli(["disable", id]);
  expect(wrong.status).toBe(2);
  expect(wrong.stderr).toContain("staple plugins disable acme.tools --ws");
  expect(cli(["info", id, ...ws]).stdout).toContain("enabled");
});
