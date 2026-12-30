// Run after building the package and worker server. Use only an isolated local hub and server.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const repo = dirname(import.meta.dirname);
const client = join(repo, "dist-package/staple.mjs");
const server = join(repo, "worker/dist/server.mjs");

test("packaged client on the oldest supported Node", { timeout: 90_000 }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "staple-node-")));
  t.after(() => {
    // Installed plugin artifacts are read-only.
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
    }
    rmSync(root, { recursive: true, force: true });
  });
  for (let dir = root; ; dir = dirname(dir)) {
    assert(!existsSync(join(dir, ".git")), "Use TMPDIR outside any checkout");
    if (dir === dirname(dir)) break;
  }
  const env = {
    PATH: process.env.PATH, HOME: join(root, "user"), TMPDIR: root, STAPLE_HOME: join(root, "home"),
    STAPLE_NO_UPDATE_CHECK: "1", CI: "1", DATA_DIR: join(root, "data"), HOST: "127.0.0.1",
  };
  const run = (entry, args, cwd = root) => {
    const result = spawnSync(process.execPath, [entry, ...args], { cwd, env, encoding: "utf8", timeout: 20_000 });
    assert.equal(result.status, 0, args[0] + " failed: " + result.stderr.replace(/stpl_[\w-]+/g, "[redacted]"));
    return result.stdout.trim();
  };
  const db = join(root, ".staple/staple.db");
  // init only accepts --dir. Verify its database before passing it to every workspace command.
  const init = JSON.parse(run(client, ["init", "--dir", root, "--slug", "demo", "--yes", "--json"]));
  assert.equal(init.dbPath, db);
  const cli = (...args) => run(client, [...args, "--db", db, "--json"]);
  const title = "Verify the release";
  const ref = JSON.parse(cli("new", title)).identifier;
  assert.equal(JSON.parse(cli("show", ref)).issue.title, title);
  assert(cli("ls").includes(ref));
  const backup = join(root, "snapshot.db");
  cli("backup", "export", backup);
  cli("new", "After backup");
  cli("backup", "restore", backup, "--yes");
  assert(!cli("ls").includes("After backup"));
  assert.equal(JSON.parse(cli("show", ref)).issue.title, title);

  const plugin = join(root, "plugin");
  cpSync(join(repo, "examples/plugins/template"), plugin, { recursive: true });
  run("--experimental-strip-types", [join(repo, "examples/plugins/sdk/build.mjs")], plugin);
  cli("plugins", "add", join(plugin, "dist"), "--yes");
  const id = "example.release-notes";
  cli("plugins", "enable", id, "--ws", "demo", "--grant", "task.list", "--yes");
  assert(cli("plugins", "run", id, "draft", "{}", "--ws", "demo").includes("Release notes"));

  const socket = createServer().listen(0, env.HOST);
  await once(socket, "listening");
  env.PORT = String(socket.address().port);
  await new Promise(resolve => socket.close(resolve));
  const { repositoryId } = JSON.parse(readFileSync(join(root, ".staple/repository.json"), "utf8"));
  const token = run(server, ["repo", "create", "--repo-id", repositoryId, "--vocabulary", "workspace"]);
  const child = spawn(process.execPath, [server], { cwd: root, env, timeout: 60_000, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  try {
    let output = "";
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      output += chunk;
      if (output.includes("server.listening")) break;
    }
    assert(output.includes("server.listening"));
    cli("cloud", "connect", "--endpoint", `http://${env.HOST}:${env.PORT}`, "--credential-file", "--yes", "--token", token);
    assert.equal(JSON.parse(cli("cloud", "sync")).pending, 0);
  } finally {
    child.kill();
    await closed;
  }
});
