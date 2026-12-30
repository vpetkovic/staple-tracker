/**
 * A1 — the ENVIRONMENT and RESOLUTION contract, frozen before A3 and A5.
 *
 * Nothing in the existing 562 tests pins how staple decides WHICH workspace a
 * command talks to. Every suite either passes `--db` explicitly or sets
 * `STAPLE_HOME` and uses `--ws`, so the precedence order, the walk-up, and the
 * three environment variables are entirely uncovered — and they are exactly what
 * A3 (versioned machine config, bootstrap locator, home resolution) and A5
 * (`.tasks` -> `.staple` path migration) rewrite.
 *
 * The resolution order in src/core/workspace.ts `resolveWorkspace` is:
 *
 *   1. `--db <path>`
 *   2. `--ws <slug|prefix>`  (hub lookup; an MCP call's `ws` takes the same path)
 *   3. `STAPLE_DB`
 *   4. walk up from cwd for `.staple/staple.db`, then legacy `.tasks/tasks.db`
 *
 * …and note what is NOT in that list: `STAPLE_WS`. It is documented in
 * src/mcp.ts's header and honoured by the MCP server, and the CLI ignores it.
 * Pinned below as a KNOWN divergence.
 *
 * `STAPLE_LABS` (forcing Labs experiments on or off for one process) is pinned
 * at the end: read once at start, never written to `config.json` or a workspace.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  bareEnv,
  CLI_ENTRY,
  MCP_ENTRY,
  removeDir,
  runCliAt,
  tempDir,
  TSX_CLI,
} from "./fixtures/characterize-support.js";
import { checkpointArgs } from "./fixtures/contract-support.js";
import { bundleEntryNodeArgs } from "./fixtures/test-bundles.js";
import {
  ENV_COMPUTER_FLAG,
  ENV_GRADUATED_FLAG,
  ENV_WORKSPACE_FLAG,
  registerLabsEnvFixture,
} from "./fixtures/labs-env-fixture.js";
import { updateConfig } from "../src/config/file.js";
import { openDb } from "../src/core/db.js";

let home: string;
let root: string;
/** A repo workspace at <root>/outer, prefix OUT, holding the two default horizons and exactly one task, "repo task". */
let repo: string;
let repoDb: string;
/** A deeply nested directory inside that repo, for the walk-up cases. */
let nested: string;
/** A global workspace `gws`, prefix GWS, holding the two default horizons and exactly one task, "global task". */
let globalDb: string;
/** A directory with no workspace at or above it that staple can reach. */
let orphan: string;

// R5e (STA-185) put the kind's terminal fallback at the head of every `ls` row;
// `◇` is the seeded `task` mark. The columns after it are unchanged. Every
// workspace is created with the horizons Now and Next (milestones, `⚑`), which
// take numbers 1 and 2, so the one task each workspace holds is number 3.
const REPO_ROW =
  "⚑ ◌  OUT-1     backlog     Now · milestone\n" +
  "⚑ ◌  OUT-2     backlog     Next · milestone\n" +
  "◇ ◌  OUT-3     backlog     repo task\n";
const GLOBAL_ROW =
  "⚑ ◌  GWS-1     backlog     Now · milestone\n" +
  "⚑ ◌  GWS-2     backlog     Next · milestone\n" +
  "◇ ◌  GWS-3     backlog     global task\n";

beforeAll(() => {
  home = tempDir("char-env-home");
  root = tempDir("char-env-root");
  orphan = tempDir("char-env-orphan");
  repo = join(root, "outer");
  nested = join(repo, "a", "b", "c");
  mkdirSync(nested, { recursive: true });
  repoDb = join(repo, ".staple", "staple.db");
  globalDb = join(home, "workspaces", "gws.db");

  const cli = (cwd: string, args: string[], env: Record<string, string> = {}) =>
    runCliAt(cwd, args, { STAPLE_HOME: home, STAPLE_AGENT: "char-env", ...env });

  expect(cli(repo, ["init"]).status).toBe(0);
  expect(cli(repo, ["init", "--global", "gws"]).status).toBe(0);
  expect(cli(repo, ["new", "repo task"]).status).toBe(0);
  expect(cli(repo, ["new", "global task", "--db", globalDb]).status).toBe(0);
}, 120_000);

afterAll(() => {
  removeDir(home);
  removeDir(root);
  removeDir(orphan);
});

function ls(cwd: string, args: string[] = [], env: Record<string, string> = {}) {
  return runCliAt(cwd, ["ls", ...args], { STAPLE_HOME: home, ...env });
}

// ------------------------------------------------------------------- walk-up

describe("workspace walk-up from cwd", () => {
  it("finds the workspace database from the repo root and from a nested directory alike", () => {
    expect(ls(repo).stdout).toBe(REPO_ROW);
    expect(ls(nested).stdout).toBe(REPO_ROW);
  }, 30_000);

  // MOVED BY A5 (deliberate): the message names both layouts now, because both
  // are searched. Exit 3 and the sentence structure are unchanged.
  it("pins the not_found message and exit 3 when nothing is found at or above cwd", () => {
    const result = ls(orphan);
    expect(result.status).toBe(3);
    expect(result.stderr).toBe(
      "error(not_found): No .staple/staple.db (or legacy .tasks/tasks.db) found here or above. " +
        "Run `staple init` to create one, or pass --ws <slug> / --db <path>.\n",
    );
  });

  /**
   * MOVED BY A5 (deliberate) — this pin INVERTS, which is the whole point of
   * the ticket. A1 froze the "before": the walk-up looked only for the literal
   * `.tasks/tasks.db` and a `.staple/staple.db` beside it was invisible. Both
   * are now discovered, with the current layout preferred.
   */
  it("discovers `.staple/staple.db`, and still discovers legacy `.tasks/tasks.db`", () => {
    const decoy = tempDir("char-env-decoy");
    mkdirSync(join(decoy, ".staple"), { recursive: true });
    expect(runCliAt(decoy, ["init", "--global", "decoyws"], { STAPLE_HOME: home }).status).toBe(0);
    spawnSync("cp", [join(home, "workspaces", "decoyws.db"), join(decoy, ".staple", "staple.db")]);
    expect(ls(decoy).status).toBe(0);

    // …and the legacy layout still resolves during the compatibility window.
    const legacy = tempDir("char-env-legacy");
    mkdirSync(join(legacy, ".tasks"), { recursive: true });
    spawnSync("cp", [join(home, "workspaces", "decoyws.db"), join(legacy, ".tasks", "tasks.db")]);
    expect(ls(legacy).status).toBe(0);

    removeDir(decoy);
    removeDir(legacy);
  }, 30_000);
});

// ---------------------------------------------------------------- precedence

describe("workspace selector precedence", () => {
  it("STAPLE_DB beats the cwd walk-up", () => {
    expect(ls(nested, [], { STAPLE_DB: globalDb }).stdout).toBe(GLOBAL_ROW);
  });

  it("--db beats STAPLE_DB", () => {
    expect(ls(nested, ["--db", repoDb], { STAPLE_DB: globalDb }).stdout).toBe(REPO_ROW);
  });

  it("an explicit --ws beats STAPLE_DB", () => {
    const result = ls(nested, ["--ws", "outer"], { STAPLE_DB: globalDb });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(REPO_ROW);
    expect(result.stderr).toBe("");
  });

  it("--ws resolves through the hub by slug and by prefix, case-insensitively", () => {
    for (const selector of ["gws", "GWS", "gWs"]) {
      expect(ls(orphan, ["--ws", selector]).stdout, selector).toBe(GLOBAL_ROW);
    }
  }, 40_000);

  it("pins the two distinct not_found messages for a bad --ws and a bad --db", () => {
    const badWs = ls(orphan, ["--ws", "nope"]);
    expect(badWs.status).toBe(3);
    expect(badWs.stderr).toBe(
      'error(not_found): No workspace "nope" in the hub. Run staple hub ls.\n',
    );

    const missing = join(home, "definitely-absent.db");
    const badDb = ls(orphan, ["--db", missing]);
    expect(badDb.status).toBe(3);
    expect(badDb.stderr).toBe(
      `error(not_found): No workspace at ${missing}. ` +
        "Run `staple init` in the repo (or `staple init --global <slug>`).\n",
    );
  }, 30_000);

  /**
   * The MCP twin of the --ws case: a server pinned by STAPLE_DB (as every
   * `staple run drive` session is) must still send a call that names `ws` to
   * that workspace, and a call without `ws` to the pinned one, not the cwd's.
   */
  it("an MCP call's ws beats STAPLE_DB, and STAPLE_DB beats the server's cwd", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [TSX_CLI, MCP_ENTRY],
      cwd: nested,
      env: bareEnv({ STAPLE_HOME: home, STAPLE_AGENT: "char-env", STAPLE_DB: globalDb }),
      stderr: "ignore",
    });
    const client = new Client({ name: "characterize-env", version: "0.0.0" });
    await client.connect(transport);
    const titles = async (args: Record<string, string>) => {
      const result = (await client.callTool({ name: "list_tasks", arguments: args })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
      };
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      const payload = JSON.parse(result.content[0]!.text!) as { items: Array<{ title: string }> };
      return payload.items.map((item) => item.title);
    };
    try {
      expect(await titles({ ws: "outer" })).toEqual(["Now", "Next", "repo task"]);
      expect(await titles({})).toEqual(["Now", "Next", "global task"]);
    } finally {
      await client.close();
    }
  }, 60_000);

  /**
   * KNOWN divergence between surfaces. src/mcp.ts resolves with
   * `{ db: STAPLE_DB, ws: STAPLE_WS }`; src/cli.ts passes only the parsed flags,
   * so STAPLE_WS does nothing on the CLI. A harness that configures one agent's
   * environment for both surfaces gets two different workspaces.
   */
  it("KNOWN: STAPLE_WS is honoured by MCP and ignored by the CLI", () => {
    const result = ls(orphan, [], { STAPLE_WS: "gws" });
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("No .staple/staple.db (or legacy .tasks/tasks.db) found here or above");
  });
});

// ------------------------------------------------------------------ identity

describe("agent identity resolution", () => {
  /**
   * `agentName()` is `explicit ?? STAPLE_AGENT ?? USER ?? "user"`. All four rungs
   * are exercised in one workspace so the ladder is visible as a single golden.
   * contract-cli.test.ts pins the $USER rung; the literal `"user"` floor — what
   * a container with no USER set produces — is pinned only here.
   */
  it("pins the whole --agent/--author > STAPLE_AGENT > USER > \"user\" ladder", () => {
    const target = ["--db", globalDb];
    const withEnv = { STAPLE_HOME: home, STAPLE_AGENT: "env-agent", USER: "shell-user" };
    expect(runCliAt(repo, ["comment", "GWS-3", "from env", ...target], withEnv).status).toBe(0);
    expect(
      runCliAt(repo, ["comment", "GWS-3", "from user", ...target], { STAPLE_HOME: home, USER: "shell-user" }).status,
    ).toBe(0);
    expect(
      runCliAt(repo, ["comment", "GWS-3", "from flag", "--author", "flag-agent", ...target], withEnv).status,
    ).toBe(0);

    // The floor: no --author, no STAPLE_AGENT, and USER deleted outright.
    const noUser = bareEnv({ STAPLE_HOME: home });
    delete noUser.USER;
    const floor = spawnSync(
      process.execPath,
      [TSX_CLI, CLI_ENTRY, "comment", "GWS-3", "from nothing", ...target],
      { cwd: repo, env: noUser, encoding: "utf8" },
    );
    expect(floor.status).toBe(0);

    const context = JSON.parse(
      runCliAt(repo, ["show", "GWS-3", "--json", ...target], { STAPLE_HOME: home }).stdout,
    ) as { comments: Array<{ author: string; authorType: string; body: string }> };
    const authorOf = (body: string) => context.comments.find((c) => c.body === body)?.author;
    expect(authorOf("from env")).toBe("env-agent");
    expect(authorOf("from user")).toBe("shell-user");
    expect(authorOf("from flag")).toBe("flag-agent");
    // QUIRK (A6): the floor is a real, silently-accepted identity. A write from
    // an environment with nothing set is attributed to the literal string
    // "user", which is indistinguishable from a person actually named that.
    expect(authorOf("from nothing")).toBe("user");
  }, 90_000);

  it("`checkout --agent` overrides STAPLE_AGENT for the claim itself", () => {
    const result = runCliAt(repo, ["checkout", "OUT-3", "--agent", "flag-claimer", "--json"], {
      STAPLE_HOME: home,
      STAPLE_AGENT: "env-claimer",
    });
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as { checkoutAgent: string }).checkoutAgent).toBe("flag-claimer");
    expect(runCliAt(repo, checkpointArgs("OUT-3"), { STAPLE_HOME: home, STAPLE_AGENT: "flag-claimer" }).status).toBe(0);
    expect(runCliAt(repo, ["release", "OUT-3"], { STAPLE_HOME: home, STAPLE_AGENT: "flag-claimer" }).status).toBe(0);
  }, 60_000);
});

// ---------------------------------------------------------------- STAPLE_HOME

describe("STAPLE_HOME", () => {
  it("relocates the hub, the global workspaces directory, and the ui token together", () => {
    const other = tempDir("char-env-otherhome");
    // A workspace registered under `home` is invisible from a different home:
    // the hub is per-home state, with no cross-home discovery of any kind.
    expect(runCliAt(orphan, ["ls", "--ws", "gws"], { STAPLE_HOME: other }).status).toBe(3);
    expect(runCliAt(orphan, ["hub", "ls"], { STAPLE_HOME: other }).stdout).toBe("");
    expect(runCliAt(orphan, ["hub", "ls"], { STAPLE_HOME: home }).stdout).not.toBe("");
    removeDir(other);
  }, 40_000);

  /**
   * FIXED by A3 (STA-33) — this pin is the mirror of the one it replaces.
   *
   * BEFORE: staple resolved "the home" in THREE places with TWO different
   * fallbacks. `core/workspace.ts stapleHome()` used `os.homedir()`, while
   * `core/hub.ts Hub.hubPath()` and `cli.ts persistentUiToken()` used
   * `process.env.HOME ?? "~"` — which on a machine with HOME unset produced a
   * LITERAL relative directory named `~`, next to the cwd. The original
   * assertion pinned those three source expressions verbatim precisely so A3
   * would have a written "before" to replace, which is what happened.
   *
   * AFTER: STA-24 plan §2 mandates one resolver with the order
   * `--home` > `STAPLE_HOME` > bootstrap locator > `~/.staple`. All three call
   * sites now import it from `src/config/`, and the literal-`~` expression is
   * gone from the whole source tree. The behavioural coverage lives in
   * test/config-home.test.ts; this stays as the source-level guard against the
   * divergence creeping back in.
   */
  it("all three former call sites resolve the home through src/config", async () => {
    const { readCode } = await import("./fixtures/source-scan.js");
    // Read as CODE: each site now carries a comment explaining what used to be
    // there, and those comments quote the very expression under test.
    const workspaceSrc = readCode(join(CLI_ENTRY, "..", "core", "workspace.ts"));
    const hubSrc = readCode(join(CLI_ENTRY, "..", "core", "hub.ts"));
    const cliSrc = readCode(CLI_ENTRY);
    for (const [name, src] of [
      ["workspace.ts", workspaceSrc],
      ["hub.ts", hubSrc],
      ["cli.ts", cliSrc],
    ] as const) {
      expect(src, name).toMatch(/from "\.\.?\/config\//);
      expect(src, name).not.toContain('process.env.HOME ?? "~"');
    }
    // And none of them re-derives a home of its own any more.
    expect(hubSrc).toContain("join(stapleHome(), \"hub.db\")");
    expect(cliSrc).toContain("const home = stapleHome();");
  });
});

// ---------------------------------------------------------------- STAPLE_LABS

describe("STAPLE_LABS", () => {
  const ENTRY = join(CLI_ENTRY, "..", "..", "test", "fixtures", "labs-env-entry.ts");
  const WS = ENV_WORKSPACE_FLAG;
  const PC = ENV_COMPUTER_FLAG;
  let labsHome: string;
  let labsDb: string;

  /** A child with the fixture experiments registered, as staple would start under STAPLE_LABS. */
  const child = (args: string[], labs?: string) => {
    const result = spawnSync(process.execPath, bundleEntryNodeArgs("STAPLE_TEST_LABS_ENV_ENTRY", ENTRY, args), {
      cwd: repo,
      env: bareEnv({ STAPLE_HOME: labsHome, STAPLE_AGENT: "char-env", NODE_ENV: "test", ...(labs === undefined ? {} : { STAPLE_LABS: labs }) }),
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  const probe = (labs?: string) =>
    JSON.parse(child(["probe", labsDb], labs)) as {
      raw: string | null;
      overrides: Record<string, boolean>;
      ignored: Array<{ entry: string; id: string | null; reason: string }>;
      states: Array<{ id: string; stored: boolean | null; effective: boolean; source: string; lockedBy?: string }>;
    };
  const state = (states: ReturnType<typeof probe>["states"], id: string) => {
    const { stored, effective, source, lockedBy } = states.find((s) => s.id === id)!;
    return { stored, effective, source, ...(lockedBy ? { lockedBy } : {}) };
  };
  const labsRows = () =>
    (openDb(labsDb).prepare("SELECT key, value FROM meta WHERE key LIKE 'setting:labs.%' ORDER BY key").all() as Array<{ key: string; value: string }>)
      .map((row) => ({ key: row.key, value: (JSON.parse(row.value) as { value: unknown }).value }));

  beforeAll(() => {
    registerLabsEnvFixture();
    labsHome = tempDir("char-env-labs-home");
    labsDb = join(labsHome, "workspaces", "labsws.db");
    expect(runCliAt(repo, ["init", "--global", "labsws"], { STAPLE_HOME: labsHome }).status).toBe(0);
    // A person left this computer's experiment on and never touched the workspace one.
    updateConfig(labsHome, { labs: { [PC]: true } });
  }, 60_000);

  afterAll(() => removeDir(labsHome));

  it("with nothing set, every experiment reads its store", () => {
    const seen = probe();
    expect(seen.raw).toBeNull();
    expect(seen.overrides).toEqual({});
    expect(state(seen.states, WS)).toEqual({ stored: null, effective: false, source: "default" });
    expect(state(seen.states, PC)).toEqual({ stored: true, effective: true, source: "config" });
  }, 30_000);

  it("forces either scope on or off over the stored value, locked by the environment, read once at start", () => {
    // The probe sets STAPLE_LABS to the opposite in-process before it reads: nothing moves.
    const seen = probe(`${WS},${PC}=off`);
    expect(seen.raw).toBe(`${WS},${PC}=off`);
    expect(seen.overrides).toEqual({ [WS]: true, [PC]: false });
    expect(state(seen.states, WS)).toEqual({ stored: null, effective: true, source: "env", lockedBy: "env" });
    expect(state(seen.states, PC)).toEqual({ stored: true, effective: false, source: "env", lockedBy: "env" });
    expect(seen.ignored).toEqual([]);
  }, 30_000);

  it("ignores unknown ids, flags no longer experiments and malformed entries, and lists each", () => {
    const seen = probe(`nope=on, ${ENV_GRADUATED_FLAG}=off ,${WS}=maybe,${PC}=off`);
    expect(seen.overrides).toEqual({ [PC]: false });
    expect(seen.ignored.map(({ entry, id, reason }) => ({ entry, id, reason }))).toEqual([
      { entry: "nope=on", id: "nope", reason: "unknown" },
      { entry: `${ENV_GRADUATED_FLAG}=off`, id: ENV_GRADUATED_FLAG, reason: "graduated" },
      { entry: `${WS}=maybe`, id: WS, reason: "malformed" },
    ]);
    expect(state(seen.states, WS)).toEqual({ stored: null, effective: false, source: "default" });
    expect(state(seen.states, ENV_GRADUATED_FLAG)).toEqual({ stored: null, effective: true, source: "graduated" });
  }, 30_000);

  it("is shown locked, beside the stored value, by settings get and MCP get_setting", async () => {
    const labs = `${WS}=on`;
    const forced = { key: `labs.${WS}`, scope: "workspace", value: true, source: "env", version: 1, lockedBy: "env", stored: null };
    expect(JSON.parse(child(["cli", "settings", "get", `labs.${WS}`, "--json", "--db", labsDb], labs))).toEqual(forced);
    expect(child(["cli", "settings", "get", `labs.${WS}`, "--db", labsDb], labs)).toBe(`labs.${WS} = true  (env)  locked by STAPLE_LABS; stored nothing\n`);
    // Without it, the same key reads as stored.
    expect(JSON.parse(child(["cli", "settings", "get", `labs.${WS}`, "--json", "--db", labsDb]))).toEqual({ key: `labs.${WS}`, scope: "workspace", value: false, source: "default", version: 1 });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: bundleEntryNodeArgs("STAPLE_TEST_LABS_ENV_ENTRY", ENTRY, ["mcp"]),
      cwd: repo,
      env: bareEnv({ STAPLE_HOME: labsHome, STAPLE_AGENT: "char-env", STAPLE_DB: labsDb, NODE_ENV: "test", STAPLE_LABS: labs }),
      stderr: "ignore",
    });
    const client = new Client({ name: "characterize-env-labs", version: "0.0.0" });
    await client.connect(transport);
    try {
      const result = (await client.callTool({ name: "get_setting", arguments: { key: `labs.${WS}` } })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
        structuredContent?: unknown;
      };
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      expect(JSON.parse(result.content[0]!.text!)).toEqual(forced);
    } finally {
      await client.close();
    }
  }, 60_000);

  it("is never written: config.json and the workspace keep what a person stored after writes under it", () => {
    const before = readFileSync(join(labsHome, "config.json"), "utf8");
    const labs = `${WS}=on,${PC}=off`;
    // A computer write and a workspace settings write, each in a process the variable forces.
    child(["cli", "config", "set", "port", "4555"], labs);
    child(["cli", "settings", "set", "queue.requireEstimate", "true", "--db", labsDb], labs);
    child(["cli", "new", "made under STAPLE_LABS", "--db", labsDb], labs);

    const after = JSON.parse(readFileSync(join(labsHome, "config.json"), "utf8")) as Record<string, unknown>;
    expect(after.port).toBe(4555);
    expect(after.labs).toEqual((JSON.parse(before) as { labs: unknown }).labs);
    expect(after.labs).toEqual({ [PC]: true });
    expect(labsRows()).toEqual([]);

    // A process started without it reads only what is stored.
    const seen = probe();
    expect(state(seen.states, WS)).toEqual({ stored: null, effective: false, source: "default" });
    expect(state(seen.states, PC)).toEqual({ stored: true, effective: true, source: "config" });
  }, 60_000);
});
