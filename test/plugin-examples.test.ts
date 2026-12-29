import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, expectTypeOf, it, vi } from "vitest";
import type { Context, Handlers, PluginError } from "../examples/plugins/sdk/index.js";
import type { Capability } from "../src/core/plugins/compatibility.js";
import type { PluginErrorCode, PluginMethod, RpcParams } from "../src/core/plugins/protocol.js";
import { initWorkspace } from "../src/core/workspace.js";
import { testPackageDir } from "./fixtures/package-payload.js";

const root = mkdtempSync(join(tmpdir(), "plugin-examples-"));
const env = {
  PATH: process.env.PATH?.split(delimiter).filter(entry => !entry.includes("node_modules")).join(delimiter),
  HOME: root, XDG_CONFIG_HOME: root, TMPDIR: root,
  STAPLE_HOME: join(root, "home"), STAPLE_NO_UPDATE_CHECK: "1", NODE_NO_WARNINGS: "1",
};
const options = { env, cwd: root, encoding: "utf8", timeout: 30_000 } as const;
const bin = join(root, "prefix/node_modules/staple-cli/staple.mjs");
const github = join(root, "github.mjs");
const examples = ["template", "notify-webhook", "tiny-issues"];
const project = (name: string) => join(root, name, name);

beforeAll(() => {
  const tarball = execFileSync("npm", ["pack", testPackageDir(), "--silent", "--ignore-scripts"], options).trim();
  execFileSync("npm", ["install", "--prefix", "prefix", "--offline", "--ignore-scripts", "--no-fund", "--no-audit",
    join(root, tarball)], options);
  // Only the GitHub transport is replaced. Staple reads and checks the actual release archive.
  writeFileSync(github, `
    import { readFileSync } from "node:fs";
    globalThis.fetch = async url => {
      if (url.endsWith("/git/ref/tags/v1")) return Response.json({ object: { type: "commit", sha: "a".repeat(40) } });
      if (url.endsWith("/releases/tags/v1")) return Response.json({ id: 1, tag_name: "v1", assets: [{ id: 2, name: "staple-plugin.tgz" }] });
      if (url.endsWith("/releases/assets/2")) return new Response(readFileSync(process.env.ASSET));
      throw new Error("Unexpected URL " + url);
    };
  `);
  for (const name of examples) {
    const cwd = project(name);
    for (const folder of ["sdk", name]) {
      cpSync(join("examples/plugins", folder), join(root, name, folder), {
        recursive: true, filter: file => !["dist", "node_modules", "staple-plugin.tgz"].includes(basename(file)),
      });
    }
    execFileSync(process.execPath, ["../sdk/build.mjs"], { ...options, cwd });
    const output = execFileSync(process.execPath, ["--test", "--test-reporter=tap"], { ...options, cwd });
    expect(output).toMatch(/# pass [1-9]/);
    expect(execFileSync("tar", ["-tzf", "staple-plugin.tgz"], { ...options, cwd }).trim().split("\n").sort())
      .toEqual(["LICENSE", "main.mjs", "staple-plugin.json"]);
  }
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("keeps the optional SDK types aligned with protocol 1.0", () => {
  type Method = Exclude<PluginMethod, "initialize" | "shutdown">;
  expectTypeOf<keyof Handlers>().toEqualTypeOf<Method>();
  expectTypeOf<PluginError["code"]>().toEqualTypeOf<PluginErrorCode>();
  expectTypeOf<Context["grants"]>().toEqualTypeOf<Capability[]>();
  type ParametersByMethod = { [M in Method]: Parameters<NonNullable<Handlers[M]>>[0] };
  expectTypeOf<{ [M in Method]: RpcParams<M> }>().toMatchTypeOf<ParametersByMethod>();
});

it.each(["directory", "release"])("runs all examples from a %s against the packed CLI", async source => {
  const cwd = join(root, source);
  mkdirSync(cwd);
  const home = join(cwd, "home");
  vi.stubEnv("STAPLE_HOME", home);
  const { dbPath, store } = initWorkspace({ global: true, slug: "demo" });
  store.db.close();
  const args = (...words: string[]) => [bin, ...words, "--db", dbPath];
  const run = (words: string[], extra = {}) => execFileSync(process.execPath, args(...words), {
    ...options, cwd, env: { ...env, STAPLE_HOME: home, ...extra },
  }).trim();
  for (const name of examples) {
    const folder = project(name);
    const local = source === "directory";
    const target = local ? join(folder, "dist") : "github:example/" + name + "@v1";
    const result = run(["plugins", "add", target, "--yes"], local ? {} : {
      NODE_OPTIONS: "--import=" + pathToFileURL(github).href, ASSET: join(folder, "staple-plugin.tgz"),
    });
    expect(result).toContain("Installed example.");
  }

  const ws = ["--ws", "demo"];
  const notes = "example.release-notes";
  run(["plugins", "enable", notes, ...ws, "--grant", "task.list", "--yes"]);
  const draft = () => run(["plugins", "run", notes, "draft", "{}", ...ws]);
  expect(draft()).toContain("Nothing finished yet");

  const received: string[] = [];
  const seen = new Set<string>();
  const effects: string[] = [];
  const receiver = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const event = JSON.parse(body);
    const key = String(req.headers["idempotency-key"]);
    if (req.headers.authorization !== "Bearer demo" || key !== event.key) return res.writeHead(403).end();
    received.push(key);
    if (!seen.has(key)) {
      seen.add(key);
      effects.push(event.title);
    }
    // Leave the first response open so the watcher cannot acknowledge the effect.
    if (received.length > 1) res.writeHead(204).end();
  }).listen(0, "127.0.0.1");
  await once(receiver, "listening");
  const address = receiver.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  const credentials = { HOOK_URL: "http://127.0.0.1:" + address.port, HOOK_TOKEN: "demo" };
  const webhook = "example.notify-webhook";
  let child: ChildProcess | undefined;
  let output = "";
  let task: string;
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
  const start = async () => {
    output = "";
    child = spawn(process.execPath, args("plugins", "watch", ...ws, "--plugin", webhook), {
      cwd, env: { ...env, STAPLE_HOME: home, ...credentials },
    });
    child.stdout!.on("data", bytes => { output += bytes; });
    child.stderr!.on("data", bytes => { output += bytes; });
    await wait(() => expect(output).toContain("Watching demo"));
  };
  async function stop(signal: NodeJS.Signals) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, "exit");
    child.kill(signal);
    await exit;
  }
  try {
    run(["plugins", "enable", webhook, ...ws, "--set", "url=HOOK_URL", "--set", "token=HOOK_TOKEN", "--yes"], credentials);
    await start();
    task = JSON.parse(run(["new", "Keep maps offline", ...ws, "--json"])).identifier;
    run(["done", task, ...ws]);
    await wait(() => expect(received, output).toHaveLength(1));
    await stop("SIGKILL");
    await start();
    await wait(() => expect(output).toContain("Delivered"));
    await stop("SIGINT");
    expect(received).toEqual([expect.stringMatching(/:task.completed$/), received[0]]);
    expect(effects).toEqual(["Keep maps offline"]);
    expect(run(["plugins", "subscriptions", ...ws])).toContain("lag 0");
    expect(draft()).toContain("Keep maps offline");
  } finally {
    await stop("SIGKILL");
    receiver.close();
    receiver.closeAllConnections();
  }

  child = spawn(process.execPath, ["fixture.mjs", "0"], { cwd: project("tiny-issues"), env });
  try {
    const [line] = await once(child.stdout!, "data", { signal: AbortSignal.timeout(5000) });
    const port = String(line).trim().split(" ").at(-1);
    run(["plugins", "enable", "example.tiny-issues", "--yes"]);
    const connection = JSON.parse(run(["integrations", "configure", "--provider", "example.tiny-issues/issues",
      "--set", "host=bugs.example", "--set", "fixturePort=" + port]));
    expect(run(["integrations", "containers", "--connection", connection.id])).toContain("maps");
    run(["integrations", "map", ...ws, "--connection", connection.id, "--container", "maps"]);
    const url = "https://bugs.example/issues/MAP-1";
    expect(run(["integrations", "search", ...ws, "--text", "offline"])).toContain(url);
    expect(run(["integrations", "link", ...ws, "--ref", task, "--url", url, "--confirmed"])).toContain("MAP-1");
  } finally {
    await stop("SIGKILL");
  }
}, 60_000);
