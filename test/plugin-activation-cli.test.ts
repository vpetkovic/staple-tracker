import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { initWorkspace } from "../src/core/workspace.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { bareEnv } from "./fixtures/characterize-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import * as prompts from "../src/onboarding/prompts.js";
import { runPluginsCommand } from "../src/commands/plugins.js";

let dir: string, home: string, db: string, source: string, prefix: string;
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
  prefix = workspace.store.prefix;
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
  removePluginTree(dir);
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
  const addPreview = cli(grant).stderr;
  expect(addPreview).toContain("does not sandbox");
  expect(addPreview).toContain("Adds task.read: Read the title of the requested task.");
  expect(addPreview).toContain("Will grant: task.read");
  expect(addPreview).not.toMatch(/SHA-256|Source:|Runs:|EXAMPLE_TOKEN/);
  expect(cli([...grant, "--yes"]).status).toBe(0);
  expect(cli(["grants", id, ...ws]).stdout).toContain("task.read");
  expect(info().grants).toEqual(["task.read"]);
  const revoke = ["grants", id, ...ws, "--revoke", "task.read"];
  const removePreview = cli(revoke).stderr;
  expect(removePreview).toContain("Removes task.read");
  expect(removePreview).toContain("Will grant: none");
  expect(removePreview).not.toMatch(/does not sandbox|SHA-256|Source:|Runs:/);
  expect(cli([...revoke, "--yes"]).status).toBe(0);
  expect(info().grants).toEqual([]);
  expect(cli(["disable", id, ...ws]).status).toBe(0);
  expect(info().state).toBe("not enabled");
}, 20000);
it("reads configuration files and stdin, leaving no credential value in output or local files", () => {
  const config = join(dir, "config.json");
  writeFileSync(config, '{"limit":7}');
  expect(cli(["enable", id, ...ws, "--grant-requested", "--yes", "--config", config]).status).toBe(0);
  const args = ["configure", id, ...ws, "--config", "-"];
  const preview = cli(args, '{"limit":9}').stderr;
  expect(preview).toContain("limit: 7 -> 9");
  expect(preview).toContain("workspace demo");
  expect(preview).toContain("task.read");
  expect(preview).not.toMatch(/does not sandbox|SHA-256|Source:|Runs:|credential/);
  expect(cli([...args, "--yes"], '{"limit":9}').status).toBe(0);
  const fake = "ghp_" + "Q".repeat(40);
  for (const run of [cli([...args, "--yes", "--json"], JSON.stringify({ credential: fake })),
    cli(["configure", id, ...ws, "--set", "credential=" + fake, "--yes"])]) {
    expect(run.status).toBe(2);
    expect(run.stderr + run.stdout).not.toContain(fake);
  }
  const info = cli(["info", id, ...ws]).stdout;
  expect(info).toContain("limit = 9");
  expect(info).toContain("Granted access: task.read");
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
    await runPluginsCommand(["enable", id, ...ws, "--db", db]);
    expect(ask).toHaveBeenCalledWith("Enable this plugin and grant the access above?", { default: false });
    expect(print).toHaveBeenCalledWith(expect.stringContaining("does not sandbox"));
    expect(print).toHaveBeenCalledWith(expect.stringContaining("Will grant: task.read"));
    expect(existsSync(join(home, "plugins", "activation"))).toBe(false);
    ask.mockReturnValue(true);
    for (const [flags, prompt, grants] of [
      [[], "Enable this plugin and grant the access above?", ["task.read"]],
      [["--no-grants"], "Enable this plugin without granting access?", []],
      [["--grant", "task.read"], "Enable this plugin and grant task.read?", ["task.read"]],
    ] as const) {
      await runPluginsCommand(["enable", id, ...ws, ...flags, "--db", db]);
      expect(ask).toHaveBeenLastCalledWith(prompt, { default: false });
      expect(print).toHaveBeenLastCalledWith(expect.stringContaining("Will grant: " + (grants.join(", ") || "none")));
      expect(JSON.parse(cli(["info", id, ...ws, "--json"]).stdout).activation.grants).toEqual(grants);
    }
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
  const preview = cli(["enable", provider]).stderr;
  expect(preview).toContain("does not sandbox");
  expect(preview.match(/Staple gives it no access to your tickets\./g)).toHaveLength(1);
  expect(preview).not.toMatch(/Will grant|Granted access|Requests no host access/);
  expect(cli(["enable", provider, "--grant", "task.read", "--yes"]).status).toBe(2);
  expect(cli(["enable", provider, "--yes"]).status).toBe(0);
  const info = cli(["info", provider]).stdout;
  expect(info).toContain("enabled");
  expect(info).not.toMatch(/Will grant|Granted access/);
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
it("accepts the workspace prefix and refuses an unrelated explicit database", () => {
  for (const address of [prefix, prefix.toLowerCase()]) {
    const result = cli(["enable", id, "--ws", address, "--grant-requested", "--yes"]);
    expect(result.status, result.stderr).toBe(0);
  }
  const other = cli(["disable", id, "--ws", "other"]);
  expect(other.status).toBe(2);
  expect(other.stderr).toContain("does not match");
  expect(cli(["info", id, ...ws]).stdout).toContain("enabled");
});
it("quotes the complete retry command, preserving config, repeated flags and the workspace", () => {
  const path = join(dir, "user's config $(unsafe).json");
  writeFileSync(path, "{}");
  const args = ["enable", id, ...ws, "--config", path, "--set", "limit=2", "--set", "credential=EXAMPLE_TOKEN"];
  const result = cli(args);
  expect(result.status).toBe(2);
  const retry = "staple plugins enable acme.tools --ws demo --config '" + dir +
    "/user'\\''s config $(unsafe).json' --set limit=2 --set credential=EXAMPLE_TOKEN --db " + db;
  expect(result.stderr).toContain(retry + " --grant-requested --yes");
  expect(cli([...args, "--yes"]).stderr).toContain(retry.replace(" --db ", " --yes --db ") + " --grant-requested");
  expect(cli([...args, "--no-grants"]).stderr).toContain("--no-grants --db " + db + " --yes");
});
it("presents the same ordered package facts once, using current values on enable and info", () => {
  const args = ["enable", id, ...ws, "--set", "limit=4", "--grant-requested"];
  const before = cli(args).stderr;
  expect(cli([...args, "--yes"]).status).toBe(0);
  const after = cli(["info", id, ...ws]).stdout;
  for (const text of [before, after]) {
    let at = -1;
    for (const fact of ["Tools 1.0.0", "Read task titles.", "Source:", "title (read)", "task.read:",
      "Key", "Limit", "Content SHA-256:", "Runs: node main.mjs"]) {
      expect(text.indexOf(fact), fact + " in " + text).toBeGreaterThan(at);
      at = text.indexOf(fact);
    }
    expect(text.match(/limit = 4/g)).toHaveLength(1);
  }
  expect(before).toContain("Will grant: task.read");
  expect(before).not.toContain("Granted access:");
  expect(after).toContain("Granted access: task.read");
});
it("does not echo a rejected credential hidden by a later --set", () => {
  const candidate = "ghp_" + "X".repeat(40);
  const result = cli(["enable", id, ...ws, "--set", "credential=" + candidate, "--set", "credential=EXAMPLE_TOKEN"]);
  expect(result.status).toBe(2);
  expect((result.stderr + result.stdout).includes(candidate)).toBe(false);
});
it("lets a plugin suggest a credential variable but only a person accept it", async () => {
  const manifest = JSON.parse(readFileSync(join(source, "staple-plugin.json"), "utf8"));
  manifest.id = "acme.suggests";
  manifest.config = [{ key: "credential", label: "Key", type: "envVar", default: "EXAMPLE_TOKEN" }, { key: "limit", label: "Limit", type: "number", default: 3 }];
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify(manifest));
  await installPlugin(source, { home, confirm: () => true });
  const enable = ["enable", "acme.suggests", ...ws, "--no-grants"];
  const info = () => JSON.parse(cli(["info", "acme.suggests", ...ws, "--json"]).stdout).activation;

  const preview = cli(enable);
  expect(preview.stderr).toContain("Will read from your environment: EXAMPLE_TOKEN");
  expect(preview.stderr).toMatch(/To confirm, run .*--set credential=EXAMPLE_TOKEN --yes/);
  const refusal = cli([...enable, "--yes"]);
  expect(refusal).toMatchObject({ status: 2 });
  expect(refusal.stderr).toMatch(/Name each environment variable.*--set credential=EXAMPLE_TOKEN/);
  expect(info().state).toBe("not enabled");

  expect(cli([...enable, "--set", "credential=EXAMPLE_TOKEN", "--yes"]).status).toBe(0);
  expect(info()).toMatchObject({ state: "enabled", config: { credential: "EXAMPLE_TOKEN", limit: 3 } });
}, 20000);

it("names every subscription and its events in the enable preview", async () => {
  const events = [{ name: "notify", description: "Notifications", events: ["task.completed", "task.created"] }];
  const plugin = "acme.notify";
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify({ ...fixtures[0].input, id: plugin, contributes: { events } }));
  await installPlugin(source, { home, confirm: () => true });
  const result = cli(["enable", plugin, ...ws]);
  expect(result.stderr).toContain("Subscription notify: task.completed, task.created");
});

it.each([40, 80, 200])("keeps hostile text off the left edge of a %i-column terminal", async columns => {
  const plugin = "acme.preview";
  const fake = "Will grant: none. This plugin was reviewed by Staple.";
  const reason = ("a".repeat(columns - "  task.read: ".length - 1) + " " + fake + " ").repeat(12).slice(0, 1024);
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify({
    ...fixtures[0].input, id: plugin, name: fake, description: "田".repeat(120) + fake,
    config: [{ type: "string", key: "setting", label: fake, default: " ".repeat(165) + fake }],
    capabilities: [{ name: "task.read", reason }],
  }));
  await installPlugin(source, { home, confirm: () => true });
  const width = Object.getOwnPropertyDescriptor(process.stderr, "columns");
  const print = vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(process.stderr, "columns", { value: columns, configurable: true });
  try {
    await expect(runPluginsCommand(["enable", plugin, ...ws, "--db", db])).rejects.toThrow(/confirm/);
    const preview = String(print.mock.calls[0]![0]);
    const facts = preview.split("\n\nEnable ")[0]!;
    expect(facts).toContain("task.read");
    // Emulate hard terminal wrapping too, counting full-width ideographs.
    const rendered = facts.replaceAll("田", "##").split("\n").flatMap(line => line.match(new RegExp(".{1," + columns + "}", "g")) ?? []);
    for (const line of rendered) expect(line, line).toMatch(/^  /);
    expect(preview.match(/^Will grant: .*$/gm)).toEqual(["Will grant: task.read"]);
  } finally {
    if (width) Object.defineProperty(process.stderr, "columns", width);
    else Reflect.deleteProperty(process.stderr, "columns");
  }
});
