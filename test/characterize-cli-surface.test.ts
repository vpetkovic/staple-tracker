/**
 * A1 — the CLI SURFACE INVENTORY, frozen before STA-24 rewrites it.
 *
 * `contract-cli.test.ts` already pins what an error LOOKS like (envelope triple,
 * exit code) once a command has run. This suite pins something earlier and more
 * fragile: which command tokens and which flag tokens exist at all, and what the
 * dispatcher does with input it does not recognise.
 *
 * A2 replaces `tsx src/cli.ts` with a bundled `staple` executable and A6 adds a
 * bare command, `init --yes`, `open`, `doctor`, `add`, `discover`, `connect` and
 * `install`. Both tickets are re-plumbing this exact dispatcher. When a command
 * silently disappears or an existing flag stops parsing, THIS is the file that
 * has to go red — an inventory drift is otherwise invisible until an agent's
 * shell script fails in production.
 *
 * Every golden below is CURRENT behaviour, verified by probe before it was
 * written. Quirks are pinned as-is under a `QUIRK` comment, never fixed here.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCliAt, tempDir, removeDir } from "./fixtures/characterize-support.js";

let home: string;
let scratch: string;
/** A --db target that is guaranteed absent, so a command fails at resolution. */
let absentDb: string;

beforeAll(() => {
  home = tempDir("char-surface-home");
  scratch = tempDir("char-surface-cwd");
  absentDb = `${scratch}/nowhere/absent.db`;
});

afterAll(() => {
  removeDir(home);
  removeDir(scratch);
});

function cli(...args: string[]) {
  return runCliAt(scratch, args, { STAPLE_HOME: home, USER: "char-user" });
}

// ------------------------------------------------------------ command inventory

/**
 * Every token `main()`'s switch answers to, plus the flags each one declares in
 * its own parseArgs call. Hand-written from src/cli.ts and then PROVEN below by
 * running the real binary, so this table cannot quietly drift from the source.
 *
 * `values` are throwaway arguments for string-typed flags; a flag listed in
 * `booleans` is passed bare.
 */
const COMMANDS: ReadonlyArray<{
  name: string;
  /** string-typed flags, given a dummy value */
  strings: readonly string[];
  /** boolean-typed flags, passed bare */
  booleans: readonly string[];
  /** single-dash aliases parseArgs declares via `short` */
  shorts: readonly string[];
}> = [
  // MOVED BY A6 (STA-36): `init` gained the consent and output flags the plan's
  // TTY matrix names — `--yes` (permits a legacy path migration), `--json` (one
  // finite result), `--no-gitignore` (declines `.staple/.gitignore`), and
  // `--dir` so a caller can name a project other than the cwd. `--db` and
  // `--ws` are still deliberately absent; see the KNOWN test below.
  { name: "init", strings: ["slug", "global", "dir"], booleans: ["yes", "json", "no-gitignore"], shorts: [] },
  { name: "guide", strings: ["export"], booleans: ["json"], shorts: [] },
  { name: "backup", strings: ["db", "ws", "into"], booleans: ["yes", "force", "json"], shorts: [] },
  // STA-81 added `--estimate` (a duration) and `--no-estimate` (the explicit
  // clear). Both are hand-added here because this inventory never goes red on
  // its own — a flag that exists in src/cli.ts and not in this table is exactly
  // the drift the suite was written to catch.
  {
    name: "new",
    strings: [
      "db", "ws", "description", "priority", "parent", "assignee", "blocked-by", "status",
      "kind", "criteria", "estimate",
    ],
    booleans: ["json", "allow-duplicate", "no-estimate"],
    shorts: ["d", "p"],
  },
  { name: "ls", strings: ["db", "ws", "status", "kind", "assignee", "q"], booleans: ["json", "all"], shorts: ["q"] },
  { name: "explain", strings: ["db", "ws"], booleans: ["json"], shorts: [] },
  { name: "show", strings: ["db", "ws"], booleans: ["json"], shorts: [] },
  { name: "checkout", strings: ["db", "ws", "agent", "steal-if-stale"], booleans: ["json"], shorts: [] },
  { name: "start", strings: ["db", "ws", "agent", "steal-if-stale"], booleans: ["json"], shorts: [] },
  { name: "done", strings: ["db", "ws", "message"], booleans: ["json"], shorts: ["m"] },
  { name: "cancel", strings: ["db", "ws", "message"], booleans: ["json"], shorts: ["m"] },
  // `status` is the CLI's only update path, so STA-81's re-estimate lands here
  // too — same two flags as `new`.
  { name: "status", strings: ["db", "ws", "estimate"], booleans: ["json", "no-estimate"], shorts: [] },
  // The explicit estimate write: the duration is a POSITIONAL, and clearing is the
  // one boolean `--clear`, so nothing an unset variable expands to can erase it.
  { name: "estimate", strings: ["db", "ws", "agent"], booleans: ["json", "clear"], shorts: [] },
  { name: "release", strings: ["db", "ws", "if-stale"], booleans: ["json"], shorts: [] },
  { name: "block", strings: ["db", "ws", "owner", "action"], booleans: ["json"], shorts: [] },
  { name: "blocked-by", strings: ["db", "ws"], booleans: ["json", "none"], shorts: [] },
  { name: "wait", strings: ["db", "ws", "timeout", "interval"], booleans: ["json"], shorts: [] },
  { name: "link", strings: ["db", "ws"], booleans: ["json"], shorts: [] },
  { name: "comment", strings: ["db", "ws", "author"], booleans: ["json"], shorts: [] },
  { name: "tree", strings: ["db", "ws"], booleans: ["json"], shorts: [] },
  { name: "board", strings: ["db", "ws"], booleans: ["json"], shorts: [] },
  { name: "inbox", strings: ["db", "ws", "assignee"], booleans: ["json", "hub"], shorts: [] },
  {
    name: "page",
    strings: ["db", "ws", "name", "title", "tag", "project", "limit", "put", "base", "summary", "revision", "pin", "revert", "reason"],
    booleans: ["json", "archived", "retracted", "all", "include-ticket-docs", "revisions", "details", "archive", "unarchive", "retract", "restore", "person"],
    shorts: [],
  },
  { name: "doc", strings: ["db", "ws", "put", "base", "summary"], booleans: ["json", "revisions"], shorts: [] },
  { name: "events", strings: ["db", "ws", "since", "interval", "exec", "max"], booleans: ["json", "follow"], shorts: [] },
  // QUIRK (A6): `hub` never calls parseArgs. It picks its subcommand with
  // `rest.filter(a => !a.startsWith("--"))[0] ?? "ls"` and reads --json off the
  // process argv, so it accepts ANY flag and ignores --db/--ws entirely.
  { name: "hub", strings: [], booleans: [], shorts: [] },
  // MOVED BY A6 (STA-36). `ui` is now a compatibility alias for `open` and both
  // share one parseArgs table, so `ui` gained --browser/--no-browser and `open`
  // accepts the historical --no-open. `--json` is still PARSED (it is advertised
  // as global) and refused at runtime with a validation error, because a
  // long-lived foreground server has no finite result to emit.
  { name: "ui", strings: ["db", "ws", "port"], booleans: ["json", "hub", "no-open", "browser", "no-browser"], shorts: [] },
  { name: "open", strings: ["db", "ws", "port"], booleans: ["json", "hub", "no-open", "browser", "no-browser"], shorts: [] },
  // A3 (STA-33) added `config` per the STA-24 plan command table. `--home` is
  // scoped to it — the plan gives that flag to configuration and diagnostic
  // commands only — so no other row above changed.
  { name: "config", strings: ["home", "db"], booleans: ["json", "move", "yes"], shorts: [] },
  // A5 (STA-35) added `migrate`, the explicit `.tasks` -> `.staple` path
  // migration. The plan's command table folds migration into `init` and bare
  // `staple`, both of which need A6's consent machinery — and plan §1 step 4
  // requires printing "the exact migration command", which has to exist.
  { name: "migrate", strings: ["dir"], booleans: ["json", "yes"], shorts: [] },
  // A8 (STA-38) added `install`, the user-owned runtime installer. Its flags are
  // parsed inside src/install/index.ts (own parseArgs), not the shared `common`
  // set, so the flag row here names the top-level surface only.
  { name: "install", strings: ["db", "from", "bin-dir", "home", "profile"], booleans: ["json", "yes", "update-path", "check-updates", "rollback"], shorts: [] },
  // A7 (STA-37) added `doctor`. `--home` and `--dir` scope it (the plan gives
  // `--home` to the configuration and DIAGNOSTIC commands); `--only` names the
  // one check `--fix` may repair, and `--keep` is the extra consent a failed
  // path migration needs before anything chooses between two databases.
  { name: "doctor", strings: ["only", "keep", "dir", "home"], booleans: ["json", "fix", "yes"], shorts: [] },
  // A9 (STA-39) added `add` and `discover` — the explicit one-project operation
  // and the bounded scan. Neither takes --db or --ws: both name a PATH, and a
  // path is not a workspace selector.
  { name: "add", strings: ["slug"], booleans: ["json", "yes", "no-gitignore", "migrate"], shorts: [] },
  {
    name: "discover",
    strings: ["select", "depth"],
    booleans: ["json", "yes", "all-found", "follow-symlinks", "cross-filesystems"],
    shorts: [],
  },
  // R3b (STA-172) added `milestone`, one dispatcher token with eight subcommands
  // (ls, show, new, set, add, rm, mv, reorder) sharing one parseArgs table, the
  // way `statuses`/`kinds` do. `-m` is the member note on `add`.
  {
    name: "milestone",
    strings: ["db", "ws", "target", "start", "from-epic", "before", "after", "at", "to", "base", "note"],
    booleans: ["json", "all", "preview"],
    shorts: ["m"],
  },
  // R6d (STA-179) added `settings`, the WORKSPACE twin of `config`: registered
  // workspace values (queue.policy first) with their provenance. Only the
  // common flags — a setting is selected by positional key, never by flag.
  { name: "settings", strings: ["db", "ws"], booleans: ["json"], shorts: [] },
  // `labs`: the experiments on this computer and in a workspace, and the person's on, off and
  // reset (src/commands/labs.ts). `--person` is the decision every write needs.
  { name: "labs", strings: ["db", "ws"], booleans: ["json", "person", "help"], shorts: ["h"] },
  // R2c (STA-168) added `queue`, one dispatcher token with seven subcommands
  // (ls, next, add, rm, mv, reorder, prune) sharing one parseArgs table, the way
  // `milestone` does. `-m` is the entry note on `add`; `--effective` switches
  // the listing from PLAN order to the order agents actually receive.
  {
    name: "queue",
    strings: ["db", "ws", "actor", "before", "after", "at", "base", "note"],
    booleans: ["json", "all", "effective"],
    shorts: ["m"],
  },
  // `budget` records provider usage readings in this MACHINE's hub.db, so it takes
  // no --db or --ws: there is no workspace to select.
  {
    name: "budget",
    // The reads added `--since`, `--limit` and `--cursor` (`budget history`).
    // Automatic collection (`budget setup|unsetup|status|collect`) added the account,
    // directory, interval and bound flags, and the consent and opt-out booleans.
    strings: [
      "source", "account", "provider", "config-dir", "codex-home", "limit-key", "used", "resets-at", "since", "limit", "cursor",
      "claude-account", "codex-account", "claude-config-dir", "interval", "max-files",
    ],
    booleans: ["json", "help", "tee", "no-statusline", "no-watcher", "yes", "quiet"],
    shorts: [],
  },
  // Execution attempts: `attempt` reports on the attempt the caller holds, or, given an
  // attempt id, reads one (`--limit`/`--cursor` page its transitions). It was dispatched
  // before this table knew it; `attempts <ref>` is the bounded list.
  {
    name: "attempt",
    strings: ["db", "ws", "agent", "reason", "message", "comment-id", "doc", "limit", "cursor"],
    booleans: ["json", "help"],
    shorts: ["h", "m"],
  },
  { name: "attempts", strings: ["db", "ws", "limit", "cursor"], booleans: ["json", "help"], shorts: ["h"] },
  // `compare`: the certified plan (labor, coverage, critical path) of named issues.
  { name: "compare", strings: ["db", "ws"], booleans: ["json", "help"], shorts: ["h"] },
  // `timing quality`: one quality state per timing record, and coverage over the eligible population.
  {
    name: "timing",
    strings: ["db", "ws", "kind", "parent", "since", "include", "exclude", "exclude-reason", "limit", "cursor"],
    booleans: ["json", "help"],
    shorts: ["h"],
  },
  // `calibrate`: calibration cohorts over trusted samples, with the fallback and a snapshot id;
  // `--for` forecasts the durations of the issues named.
  {
    name: "calibrate",
    strings: ["db", "ws", "kind", "priority", "parent", "since", "include", "limit", "cursor", "for", "model"],
    booleans: ["json", "help", "samples"],
    shorts: ["h"],
  },
  // `forecast <ref>`: the completion forecast and, apart, the budget forecast of the work.
  { name: "forecast", strings: ["db", "ws", "reserve", "account", "model"], booleans: ["json", "help"], shorts: ["h"] },
  // `run start|status|stop|pause|resume|continue`: autopilot runs. `-m` is the stop note;
  // `--run`, `--outcome` and `--reason` are continue's.
  {
    name: "run",
    strings: ["db", "ws", "actor", "scope", "max-tickets", "followups", "followup-cap", "until", "ceiling", "ceiling-account", "message", "run", "outcome", "reason"],
    booleans: ["json", "help", "all", "override"],
    shorts: ["h", "m"],
  },
  { name: "update",
    strings: ["to", "channel", "progress-file", "trigger", "limit", "for", "mode", "target", "window", "priority"],
    booleans: ["json", "yes", "no-restart", "no-skills", "when-idle", "replace-modified", "refresh", "trigger-all"],
    shorts: [] },
  { name: "plugins", strings: ["db", "ws", "input", "plugin", "subscription", "replay-from", "set", "config", "grant", "revoke", "to"], booleans: ["probe", "json", "yes", "purge-state", "grant-requested", "no-grants"], shorts: [] },
  // `skill status|install|update`: the bundled agent skill in this computer's harnesses.
  // Machine-level like `budget`, so it takes no --db or --ws.
  { name: "skill", strings: ["harness"], booleans: ["json", "yes", "replace-modified"], shorts: [] },
];

/** Every command token in one place, so a removal is a one-line diff. */
const COMMAND_NAMES = COMMANDS.map((c) => c.name);

describe("command inventory", () => {
  it("pins the exact set of command tokens the dispatcher answers to", () => {
    expect(COMMAND_NAMES).toEqual([
      "init", "guide", "backup", "new", "ls", "explain", "show", "checkout", "start", "done", "cancel",
      "status", "estimate", "release", "block", "blocked-by", "wait", "link", "comment",
      "tree", "board", "inbox", "page", "doc", "events", "hub", "ui", "open", "config",
      "migrate", "install", "doctor", "add", "discover", "milestone", "settings", "labs",
      "queue", "budget", "attempt", "attempts", "compare", "timing", "calibrate",
      "forecast", "run", "update", "plugins", "skill",
    ]);
    // 32 tokens, 29 distinct behaviours: checkout/start, done/cancel and ui/open
    // each share a case. Was 22 before A3 (STA-33) added `config`, 23 before A5
    // (STA-35) added `migrate`, 24 before A8 (STA-38) added `install`, 25 before
    // A6 (STA-36) added `open`, 26 before A7 (STA-37) added `doctor`, 27 before
    // A9 (STA-39) added `add` and `discover`, 29 before R3b (STA-172) added
    // `milestone`, 30 before R6d (STA-179) added `settings` and 31 before R2c
    // (STA-168) added `queue`. The rest of the
    // epic still owes
    // this list: connect, disconnect (STA-25 / B1-B4), and mcp — which today is
    // handled by the PACKAGED entrypoint (src/package/staple.ts) rather than by
    // this dispatcher. Whoever adds an `mcp` case here must delete that branch
    // in the same change rather than leaving two.
    // 33 with `budget` (provider budget telemetry), 35 with `attempt` (dispatched
    // since execution attempts, missing here until the read surfaces) and `attempts`.
    // 36 with `estimate`, the explicit estimate write. 37 with `compare`, the
    // certified plan of named issues. 38 with `timing`, the timing quality read.
    // 39 with `calibrate`, the calibration cohorts read. 40 with `forecast`. 41 with
    // `run`, autopilot runs. 42 with `labs`, the person's experiments. 44 with `skill`,
    // the bundled agent skill.
    expect(COMMAND_NAMES).toHaveLength(49);
  });

  it.each(COMMANDS.map((c) => c.name))(
    "`%s` is a known command, not an unknown one",
    (name) => {
      // Probed with no arguments at all: whatever it does next, it must not be
      // rejected by the default branch. `wait` and `events` would block, so the
      // runner's timeout is the backstop and a timeout still proves the token
      // was dispatched rather than rejected.
      const result = runCliAt(scratch, [name, "--db", absentDb], { STAPLE_HOME: home }, 20_000);
      expect(result.stderr).not.toContain("Unknown command");
    },
    30_000,
  );

  // MOVED BY A6 then A7: `open` and `doctor` each left this list when they
  // became real commands.
  // MOVED: `-h` left this list when every command learned `--help` and `-h`
  // (test/command-help.test.ts): `staple -h` is `staple --help`, pinned below.
  // MOVED: `--version` / `-v` left this list when source CLI invocations gained the
  // same version and `--version --json` build-identity surface as the packaged entrypoint.
  it.each(["bogus", "Init", "INIT", "ini", "task", "list", "diagnose"])(
    "`%s` is NOT a command and is rejected as validation",
    (token) => {
      const result = cli(token);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("Unknown command");
    },
    20_000,
  );

  it("`--version` from source prints the version and `--version --json` prints build identity", () => {
    const plain = cli("--version");
    expect(plain.status).toBe(0);
    expect(plain.stdout.trim()).toBeTruthy();

    const detailed = cli("--version", "--json");
    expect(detailed.status).toBe(0);
    const parsed = JSON.parse(detailed.stdout) as { version: string; installMode: string; channel: string };
    expect(parsed.version).toBe(plain.stdout.trim());
    expect(parsed.installMode).toBe("source");
    expect(parsed.channel).toBe("dev");
  });

  /**
   * The message a wrapper script greps. Pinned verbatim, backticks included.
   *
   * QUIRK (A6): this is the ONE error the CLI prints without the
   * `error(<code>): ` prefix that every StapleError gets — it is written
   * straight to stderr from the default branch, not thrown. A script matching
   * /^error\(/ to detect failure misses it entirely, even though the exit code
   * is a correct 2.
   */
  it("pins the unknown-command message verbatim, prefix-less", () => {
    const result = cli("bogus");
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe('Unknown command "bogus". Run `staple help`.\n');
    expect(result.stderr.startsWith("error(")).toBe(false);
    expect(result.status).toBe(2);
  });

  it("pins the unknown-command JSON envelope, which carries no detail key", () => {
    const result = cli("bogus", "--json");
    expect(result.stdout).toBe("");
    const envelope = JSON.parse(result.stderr.trim()) as Record<string, unknown>;
    expect(envelope).toEqual({
      code: "validation",
      message: 'Unknown command "bogus". Run `staple help`.',
      retryable: false,
    });
    // Hand-built at the default branch rather than routed through errorEnvelope,
    // so unlike every thrown error it has no `detail` key at all.
    expect(Object.keys(envelope).sort()).toEqual(["code", "message", "retryable"]);
  });
});

// ----------------------------------------------------------------- flag inventory

describe("flag inventory", () => {
  it.each(COMMANDS.filter((c) => c.strings.length + c.booleans.length > 0))(
    "`$name` accepts every flag in its golden and no parse error names one",
    ({ name, strings, booleans }) => {
      const args = [name];
      for (const flag of strings) {
        // --db points at a file that is not there, so resolution fails fast
        // instead of touching a real workspace; --port gets a value that makes
        // server.listen throw synchronously rather than bind and hang.
        args.push(`--${flag}`, flag === "db" ? absentDb : flag === "port" ? "abc" : "x");
      }
      for (const flag of booleans) args.push(`--${flag}`);
      const result = runCliAt(scratch, args, { STAPLE_HOME: home, STAPLE_LABS: "pages" }, 20_000);
      // The command itself is expected to fail (no workspace); what must NOT
      // appear is parseArgs rejecting one of the tokens above.
      expect(result.stderr).not.toContain("Unknown option");
    },
    30_000,
  );

  it.each(COMMANDS.filter((c) => c.shorts.length > 0))(
    "`$name` accepts its single-dash aliases",
    ({ name, shorts }) => {
      for (const short of shorts) {
        const result = runCliAt(scratch, [name, `-${short}`, "x", "--db", absentDb], { STAPLE_HOME: home }, 20_000);
        expect(result.stderr, `-${short}`).not.toContain("Unknown option");
      }
    },
    30_000,
  );

  it.each(COMMANDS.filter((c) => c.name !== "hub"))(
    "`$name` rejects a flag that is not in its golden",
    ({ name }) => {
      const result = runCliAt(scratch, [name, "--zzz-not-a-real-flag", "--json"], { STAPLE_HOME: home, STAPLE_LABS: "pages" }, 20_000);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("Unknown option");
      expect(result.stderr).toContain("--zzz-not-a-real-flag");
    },
    30_000,
  );

  /**
   * PARTLY MOVED BY A6 (STA-36). `--json` is now accepted by `init` and emits
   * the finite result the plan requires; `--db` and `--ws` are still rejected,
   * deliberately, because the plan is explicit that they "continue to target
   * EXISTING workspaces; they do not change what `init` means".
   *
   * QUIRK (still open, for whoever unifies the flag surface): both are
   * advertised in the help text as GLOBAL flags while two commands do not take
   * them.
   */
  it("KNOWN: `init` still rejects the documented global flags --db and --ws", () => {
    for (const flag of ["--db", "--ws"]) {
      const result = runCliAt(scratch, ["init", flag, "x"], { STAPLE_HOME: home }, 20_000);
      expect(result.status, flag).toBe(2);
      expect(result.stderr, flag).toContain("Unknown option");
    }
  }, 40_000);

  /**
   * QUIRK (A6), HALF FIXED: `hub` still swallows unknown FLAGS, and an unknown
   * SUBCOMMAND is now a refusal rather than a usage line on stdout with exit 0.
   *
   * ## Why the flag half stays and the subcommand half went
   *
   * The flag tolerance is defended by "every typo does less, never more": a mistyped
   * `--yes` leaves `prune` previewing, and a mistyped `--with-links` leaves the cross-link
   * cascade off. That argument is sound and the behaviour is unchanged.
   *
   * It does NOT extend to the subcommand, and STA-283 is where that became visible.
   * Printing usage to stdout with `process.exitCode` left at 0 means
   * `staple hub prun --yes && next-step` runs the next step — the typo did MORE, not less,
   * which is the exact opposite of the property the tolerance is justified by. A `--json`
   * caller also got a bare usage line on stdout where an error envelope belonged. Every
   * sibling group in that switch already threw here; `hub` was the one that did not.
   */
  it("KNOWN: `hub` swallows unknown flags, but REFUSES an unknown subcommand", () => {
    const flagged = cli("hub", "--zzz-not-a-real-flag");
    expect(flagged.status).toBe(0);
    expect(flagged.stderr).toBe("");

    /**
     * GOLDEN MOVED (STA-283): exit 2 and stderr, where it was exit 0 and stdout.
     *
     * The usage line itself is unchanged apart from `registry` joining it. What moved is
     * the channel and the exit code, and those are the parts a script reads.
     */
    const badSub = cli("hub", "not-a-subcommand");
    expect(badSub.status).toBe(2);
    expect(badSub.stdout).toBe("");
    expect(badSub.stderr).toContain('Unknown hub subcommand "not-a-subcommand"');
    expect(badSub.stderr).toContain(
      "usage: staple hub [ls|links|events|unregister|prune|unlink|registry]",
    );
  }, 30_000);

  /**
   * QUIRK (A2): a parseArgs failure without --json prints the RAW Node error
   * object — `TypeError [ERR_PARSE_ARGS_UNKNOWN_OPTION]`, a full stack, and the
   * absolute path of src/cli.ts — because the catch block only formats errors
   * that are `instanceof StapleError`, and it normalizes the parse error into a
   * StapleError for the exit code WITHOUT using it for the message.
   *
   * A2 bundles the CLI into a single .mjs; this leaks the bundle's internals to
   * any user who mistypes a flag. Pinned, not fixed.
   */
  /**
   * GOLDEN MOVED, and the quirk is FIXED (STA-283).
   *
   * This pinned a real defect by name: a parse error without `--json` printed a raw Node
   * stack, leaked an absolute source path, and never showed `error(validation)` — while the
   * same failure under `--json` was a clean envelope. The cause was one word in `cli.ts`: the
   * normalisation turned the `ERR_PARSE_ARGS` failure into a `StapleError` and the exit code
   * came from it, but the print branch tested the ORIGINAL error, so every usage error fell
   * through to `console.error(error)`.
   *
   * It surfaced because two sibling registry commands spell a consent differently —
   * `hub registry publish --enable` versus `hub registry backup enable` — so `backup --enable`
   * is the natural typo and it stack-traced. The fix is tree-wide: `ls --nope` is clean too,
   * which is what this now pins.
   */
  it("a parse error without --json is a clean validation error, like every other failure", () => {
    const result = cli("ls", "--nope");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("error(validation):");
    expect(result.stderr).toContain("Unknown option '--nope'");
    // No stack, and no absolute source path leaked into an ordinary usage error.
    expect(result.stderr).not.toContain("at parseArgs");
    expect(result.stderr).not.toContain("ERR_PARSE_ARGS_UNKNOWN_OPTION");
    // `--json` is unchanged: it was always a clean envelope, and that is what
    // contract-cli.test.ts pins. The two no longer diverge.
    const asJson = cli("ls", "--nope", "--json");
    expect(JSON.parse(asJson.stderr.trim())).toEqual({
      code: "validation",
      message: "Unknown option '--nope'",
      retryable: false,
    });
  }, 30_000);
});

// -------------------------------------------------------------------- help surface

describe("help surface", () => {
  /**
   * MOVED BY A6 (STA-36), exactly as A1 said it would be. The original assertion
   * pinned bare `staple` == `staple help` and carried the note: "a bare `staple`
   * is help today. The accepted plan makes it 'initialize if needed, then open
   * the UI' — so this assertion is EXPECTED to be rewritten by A6, deliberately,
   * rather than to break by surprise."
   *
   * What survives unchanged is the half a script depends on: `help` and
   * `--help` are still the same text and still exit 0. What changed is that a
   * bare invocation is now the interactive lifecycle, which in this (non-TTY)
   * runner is the plan's refusal — validation exit 2, no mutation. The full
   * behaviour lives in `init-lifecycle.test.ts`.
   */
  it("prints the same help for `help`, `--help` and `-h`, all exit 0", () => {
    const word = cli("help");
    const flag = cli("--help");
    const short = cli("-h");
    for (const result of [word, flag, short]) {
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
    }
    expect(flag.stdout).toBe(word.stdout);
    expect(short.stdout).toBe(word.stdout);
    expect(word.stdout.startsWith("staple — local-first task tracker for coding agents")).toBe(true);
  }, 30_000);

  it("a bare invocation is the lifecycle command, not help", () => {
    const bare = cli();
    expect(bare.status).toBe(2);
    expect(bare.stdout).toBe("");
    expect(bare.stderr).toContain("Bare `staple` is the interactive command");
    expect(bare.stderr).not.toContain("Unknown command");
  }, 30_000);

  it("documents every command token it dispatches", () => {
    const help = runCliAt(scratch, ["help"], { STAPLE_HOME: home, STAPLE_LABS: "pages" }).stdout;
    // `start` and `cancel` are documented on shared lines with their aliases.
    for (const name of COMMAND_NAMES) {
      expect(help, name).toContain(name);
    }
  });

  it("pins the help section headings a reader navigates by", () => {
    const help = cli("help").stdout;
    const headings = help.split("\n").filter((l) => /^[A-Z][A-Za-z &]*$/.test(l));
    // "Approval gates" arrived with STA-143 and sits with the flow it belongs to;
    // "Milestones" (STA-172) follows it, planning beside the flow it orders;
    // "Workspace vocabulary" arrived with STA-140 (staple statuses / kinds) and sits
    // last, after the global flags, because it is configuration rather than work.
    expect(headings).toEqual([
      "Workspace",
      "Tasks",
      "Flow",
      "Approval gates",
      "Milestones",
      // R2c (STA-168) put the queue between the plans it orders and the log that
      // records them: a reader who has just learned what a milestone is meets
      // the thing that decides what comes out of one next.
      "The pickup queue",
      // Autopilot runs work the queue, so they follow it.
      "Autopilot runs",
      "Documents & events",
      "UI",
      // Provider budget telemetry is machine-level, like the UI: it sits after it.
      "ACP agents",
      "Provider budget",
      "Workspace vocabulary",
    ]);
  });

  it("names budget forget, and its consent, in the Provider budget section and in budget --help", () => {
    const help = cli("help").stdout;
    const section = help.slice(help.indexOf("Provider budget"), help.indexOf("Durations (<dur>)"));
    expect(section).toContain("budget forget <reading-id>... [--yes]");
    expect(section).toContain("without --yes only the preview");
    const own = cli("budget", "--help");
    expect(own.status).toBe(0);
    expect(own.stdout).toContain("budget forget <reading-id>... [--yes]");
    expect(own.stdout).toContain("Without --yes it\n              only previews, exit 2");
  });

  it("pins the global-flag and status footer scripts read", () => {
    const help = cli("help").stdout;
    expect(help).toContain("Global flags (before or after the command, with the same meaning):");
    expect(help).toContain("--db <path>, --ws <slug|prefix>  (default: walk up for .staple/staple.db,");
    expect(help).toContain("--agent <name>  who acts on any write; else $STAPLE_AGENT, else $USER.");
    /**
     * ISSUE_STATUSES order, verbatim — `board` renders its columns in exactly
     * this sequence for a DEFAULT workspace, so `done` sitting BEFORE `blocked`
     * is load-bearing, not a typo in the help text.
     *
     * STA-140 made the footer say "built-in seed" out loud, because `staple help`
     * has no workspace in hand and can only ever print the seed — the workspace's
     * actual set comes from `staple statuses ls`. STA-143 added
     * `awaiting_approval` to that seed, between `in_review` and `done`, which is
     * where the life of a ticket puts it.
     */
    expect(help).toContain("Statuses (built-in seed;");
    expect(help).toContain(
      "backlog todo in_progress in_review awaiting_approval done blocked cancelled",
    );
  });

  /**
   * QUIRK (A6): flags that exist but are undocumented. `new --allow-duplicate`
   * and `ui --no-open` are real, load-bearing flags — `--no-open` is what CI and
   * the dev script use — and neither appears in the help text. Anything
   * generating documentation or completions from `staple help` will miss them.
   */
  it("KNOWN: --allow-duplicate and --no-open work but are absent from help", () => {
    const help = cli("help").stdout;
    expect(help).not.toContain("--allow-duplicate");
    expect(help).not.toContain("--no-open");
    // …yet both parse.
    expect(runCliAt(scratch, ["new", "t", "--allow-duplicate", "--db", absentDb], { STAPLE_HOME: home }).stderr)
      .not.toContain("Unknown option");
  }, 30_000);
});
