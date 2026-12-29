import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { initWorkspace } from "../src/core/workspace.js";
import { runCliAt } from "./fixtures/characterize-support.js";

let dir: string, home: string, src: string, db: string, log: string;
const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[0].input;
const marker = "executed";
function cli(...args: string[]) {
  return runCliAt(dir, [...args, "--db", db], {
    STAPLE_HOME: home, HOME: home, STAPLE_NETWORK_SPY_LOG: log,
    NODE_OPTIONS: "--import " + JSON.stringify(join(process.cwd(), "test/fixtures/network-spy-preload.mjs")),
  });
}
function manifest(extra = {}) {
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({ ...base, ...extra }));
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plugins-cli-"));
  home = join(dir, "home");
  src = join(dir, "source");
  mkdirSync(src);
  log = join(dir, "network.log");
  db = join(dir, "absent.db");
  manifest();
  writeFileSync(join(src, "main.mjs"), 'import { writeFileSync } from "node:fs"; writeFileSync(' + JSON.stringify(join(dir, marker)) + ', "ran");');
});
afterEach(() => {
  vi.unstubAllEnvs();
  removePluginTree(dir);
});
it("previews consent, adds, lists, shows and removes offline without running code or opening a workspace", () => {
  const preview = cli("plugins", "add", src);
  expect(preview.status).toBe(2);
  for (const expected of ["acme.tools", src, "SHA-256", "title", "task.read", "Read the title", "does not sandbox", "enabled", "--yes"])
    expect(preview.stderr).toContain(expected);
  expect(JSON.parse(cli("plugins", "list", "--json").stdout)).toEqual([]);
  const result = cli("plugins", "add", src, "--yes", "--json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "installed", plugin: { id: base.id } });
  expect(cli("plugins", "add", src, "--yes").stdout).toContain("already installed");
  expect(cli("plugins", "list").stdout).toContain(base.id);
  expect(JSON.parse(cli("plugins", "info", base.id, "--json").stdout)).toMatchObject({ manifest: base });
  expect(cli("plugins", "info", base.id).stdout).toContain("main.mjs");
  const remove = cli("plugins", "remove", base.id);
  expect(remove.status).toBe(2);
  expect(remove.stderr).not.toContain("does not sandbox");
  expect(remove.stderr).toContain("staple plugins remove acme.tools --db " + db + " --yes");
  for (const text of ["cached links", "local state", "connections"]) expect(remove.stderr.toLowerCase()).toContain(text);
  expect(JSON.parse(cli("plugins", "remove", base.id, "--yes", "--purge-state", "--json").stdout)).toMatchObject({ status: "removed" });
  expect(cli("plugins", "list").stdout).toContain("No plugins");
  for (const file of [db, log, join(dir, marker)]) expect(existsSync(file)).toBe(false);
});
it("escapes and bounds command arguments, defaults and error text on the terminal and in JSON", () => {
  const redraw = "\x1b[2J\r\n\u009b\u202e\u2066\u2028";
  manifest({ entrypoint: { type: "command", command: "python", args: ["script", redraw + "x".repeat(4000)] },
    config: [{ key: "endpoint", type: "string", label: "Site", default: "before" + redraw + "after" },
      { key: "token", type: "envVar", label: "Key", default: "DEMO_TOKEN" }] });
  const preview = cli("plugins", "add", src);
  expect(preview.status).toBe(2);
  expect(preview.stderr).toContain("before");
  expect(preview.stderr).toContain("DEMO_TOKEN");
  expect(preview.stderr).toContain("script");
  expect(preview.stderr).toContain("\\u001b");
  expect(preview.stderr.length).toBeLessThan(3000);
  const result = cli("plugins", "add", src, "--yes", "--json");
  expect(result.status).toBe(0);
  manifest({ [redraw]: 1 });
  const error = cli("plugins", "add", src);
  expect(error.status).toBe(2);
  for (const text of [preview.stderr, result.stdout, error.stderr, cli("plugins", "info", base.id).stdout])
    expect(text).not.toMatch(/[\x1b\r\u009b\u202e\u2066\u2028]/);
});
it("keeps ordinary startup, version, ls and doctor offline even with corrupt plugin storage", () => {
  vi.stubEnv("STAPLE_HOME", home);
  mkdirSync(join(dir, ".staple"));
  const ws = initWorkspace({ dir, slug: "demo" });
  db = ws.dbPath;
  ws.store.db.close();
  const before = cli("doctor", "--json");
  expect(JSON.parse(before.stdout)).toHaveProperty("ok");
  writeFileSync(join(home, "plugins"), "corrupt");
  for (const args of [["--version"], ["ls", "--json"], ["help"], ["doctor", "--json"]]) {
    const run = cli(...args);
    expect(run.status, run.stderr).toBe(args[0] === "doctor" ? before.status : 0);
    expect(run.stdout.trim().length).toBeGreaterThan(0);
  }
  expect(existsSync(log)).toBe(false);
});
it("names the damaged plugin in a removal preview and escapes astral controls in full", async () => {
  const { displayPluginText } = await import("../src/commands/plugins.js");
  expect(displayPluginText("\u{e0001}")).toBe("\\u{e0001}");
  expect(displayPluginText("a".repeat(1022) + "🦊and more")).not.toMatch(/[\ud800-\udfff]/u);
  const added = cli("plugins", "add", src, "--yes");
  expect(added.status).toBe(0);
  writeFileSync(join(home, "plugins", "installed", "acme.tools.json"), "{");
  const preview = cli("plugins", "remove", "acme.tools");
  expect(preview.stderr).toContain("acme.tools");
  expect(preview.stderr).toContain("Cannot read");
  expect(preview.stderr).toContain("--yes");
  expect(cli("plugins", "remove", "acme.tools", "--yes").status).toBe(0);
});
