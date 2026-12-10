import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

/**
 * O7a (STA-140) — `staple statuses` and `staple kinds`.
 *
 * Run through the real binary rather than against the store, because the value
 * of a CLI surface is the exit code, the parse and the printed shape, and none
 * of those are exercised by calling the store directly. `test/store-settings.test.ts`
 * owns the semantics; this owns the ergonomics.
 *
 * A fresh workspace per test: these commands change workspace-wide configuration,
 * so a shared fixture would make every test depend on the order the others ran in.
 */

let home: string;
let dbPath: string;

function staple(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    cliNodeArgs([...args, "--db", dbPath]),
    {
      env: { ...process.env, STAPLE_HOME: home, STAPLE_AGENT: "cli-test", NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
    },
  );
  return { status: result.status ?? 0, stdout: result.stdout, stderr: result.stderr };
}

const ids = (args: string[]) =>
  (JSON.parse(staple(...args).stdout) as Array<{ id: string }>).map((r) => r.id);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-cli-settings-"));
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "vocab" });
  dbPath = ws.dbPath;
  ws.store.createIssue({ title: "First task" });
  ws.store.db.close();
});

afterEach(() => {
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("staple status", () => {
  it("names its usage when the ref or the status is missing", () => {
    for (const args of [["status"], ["status", "VOCAB-1"]]) {
      const result = staple(...args, "--json");
      expect(result.status).toBe(2);
      expect(JSON.parse(result.stderr.trim().split("\n").at(-1)!)).toMatchObject({ code: "validation", message: "usage: staple status <ref> <status>" });
    }
  });
});

describe("a verb missing its issue reference", () => {
  const lastJson = (stderr: string) => JSON.parse(stderr.trim().split("\n").at(-1)!);
  const refVerbs = [
    "show", "checkout", "start", "done", "cancel", "release", "approve",
    "block", "blocked-by", "wait", "doc",
  ];

  it.each(refVerbs)("staple %s refuses with a validation error, not a crash", (verb) => {
    const json = staple(verb, "--json");
    expect(json.status).toBe(2);
    expect(lastJson(json.stderr)).toMatchObject({ code: "validation", message: `staple ${verb} needs an issue reference.` });
  });

  it("refuses a blank reference the same way, and says so on the human CLI", () => {
    const blank = staple("checkout", "  ", "--json");
    expect(blank.status).toBe(2);
    expect(lastJson(blank.stderr)).toMatchObject({ code: "validation", message: "staple checkout needs an issue reference." });
    const human = staple("checkout");
    expect(human.status).toBe(2);
    expect(human.stderr).toContain("error(validation): staple checkout needs an issue reference.");
    expect(human.stderr).not.toContain("TypeError");
  });

  it("refuses gate, request-changes and link without their references", () => {
    expect(lastJson(staple("gate", "--owner", "vp", "--json").stderr)).toMatchObject({ code: "validation", message: "staple gate needs an issue reference." });
    expect(lastJson(staple("request-changes", "-m", "redo", "--json").stderr)).toMatchObject({ code: "validation", message: "staple request-changes needs an issue reference." });
    for (const args of [["link"], ["link", "VOC-3"]]) {
      const result = staple(...args, "--json");
      expect(result.status).toBe(2);
      expect(lastJson(result.stderr)).toMatchObject({ code: "validation", message: "staple link needs two issue references: staple link <blocker> <blocked>." });
    }
  });

  it("refuses doc with a reference but no document key", () => {
    for (const args of [["doc", "VOC-3"], ["doc", "VOC-3", "--revisions"]]) {
      const result = staple(...args, "--json");
      expect(result.status).toBe(2);
      expect(lastJson(result.stderr)).toMatchObject({ code: "validation", message: "staple doc needs a document key: staple doc <ref> <key>." });
    }
  });

  it("refuses comment and status without a reference, or with a blank one, as a validation error", () => {
    for (const args of [["comment"], ["comment", " ", "hello"]]) {
      const result = staple(...args, "--json");
      expect(result.status).toBe(2);
      expect(lastJson(result.stderr)).toMatchObject({ code: "validation", message: "staple comment needs an issue reference." });
    }
    for (const args of [["status", " ", "todo"], ["status", "VOC-3", " "]]) {
      const result = staple(...args, "--json");
      expect(result.status).toBe(2);
      expect(lastJson(result.stderr)).toMatchObject({ code: "validation", message: "usage: staple status <ref> <status>" });
    }
  });

  it("still checks out an issue named by a valid reference", () => {
    const result = staple("checkout", "VOC-3", "--json");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ identifier: "VOC-3", status: "in_progress", checkoutAgent: "cli-test" });
  });
});

describe("staple block without a whole unblock descriptor", () => {
  const lastJson = (stderr: string) => JSON.parse(stderr.trim().split("\n").at(-1)!);
  const shown = () =>
    JSON.parse(staple("show", "VOC-3", "--json").stdout).issue as { status: string; unblockOwner: string | null; unblockAction: string | null };

  it.each([
    ["neither flag", [], "--owner and --action"],
    ["no action", ["--owner", "ops"], "--action"],
    ["no owner", ["--action", "grant access"], "--owner"],
    ["a blank owner", ["--owner", " ", "--action", "grant access"], "--owner"],
    ["an empty action", ["--owner", "ops", "--action", ""], "--action"],
  ])("refuses %s and does not block the ticket", (_label, flags, named) => {
    const result = staple("block", "VOC-3", ...flags, "--json");
    expect(result.status).toBe(2);
    expect(lastJson(result.stderr)).toMatchObject({
      code: "validation",
      message: `staple block needs a non-blank ${named}: staple block <ref> --owner O --action TEXT.`,
    });
    expect(shown()).toMatchObject({ status: "backlog", unblockOwner: null, unblockAction: null });
  });

  it("refuses a blank owner on a blocked ticket and keeps its whole descriptor", () => {
    expect(staple("block", "VOC-3", "--owner", "vp", "--action", "decide").status).toBe(0);
    const result = staple("block", "VOC-3", "--owner", "", "--json");
    expect(result.status).toBe(2);
    expect(lastJson(result.stderr)).toMatchObject({ code: "validation", message: expect.stringContaining("--owner and --action") });
    expect(shown()).toMatchObject({ status: "blocked", unblockOwner: "vp", unblockAction: "decide" });
  });

  it("re-running block with both replaces the descriptor", () => {
    expect(staple("block", "VOC-3", "--owner", "vp", "--action", "decide").status).toBe(0);
    const result = staple("block", "VOC-3", "--owner", "ops", "--action", "grant access");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("[unblock: ops → grant access]");
    expect(shown()).toMatchObject({ status: "blocked", unblockOwner: "ops", unblockAction: "grant access" });
  });
});

describe("staple blocked-by without a blocker list", () => {
  const lastJson = (stderr: string) => JSON.parse(stderr.trim().split("\n").at(-1)!);
  const blockers = () =>
    (JSON.parse(staple("show", "VOC-5", "--json").stdout) as { blockedBy: Array<{ identifier: string }> }).blockedBy
      .map((b) => b.identifier)
      .sort();

  beforeEach(() => {
    staple("new", "Second");
    staple("new", "Third");
    expect(staple("blocked-by", "VOC-5", "VOC-3,VOC-4").status).toBe(0);
    expect(blockers()).toEqual(["VOC-3", "VOC-4"]);
  });

  it.each([
    ["no list", []],
    ["an empty list", [""]],
    ["a list of only separators", [" , "]],
  ])("refuses %s and leaves the blockers as they were", (_label, list) => {
    const result = staple("blocked-by", "VOC-5", ...list, "--json");
    expect(result.status).toBe(2);
    expect(lastJson(result.stderr)).toMatchObject({
      code: "validation",
      message: "staple blocked-by needs a blocker list or --none: staple blocked-by <ref> <R1,R2> | staple blocked-by <ref> --none.",
    });
    expect(blockers()).toEqual(["VOC-3", "VOC-4"]);
  });

  it("refuses a list together with --none, and a second list, without touching the blockers", () => {
    const both = staple("blocked-by", "VOC-5", "VOC-3", "--none", "--json");
    expect(both.status).toBe(2);
    expect(lastJson(both.stderr)).toMatchObject({ code: "validation", message: "a blocker list and --none cannot be used together" });
    const spaced = staple("blocked-by", "VOC-5", "VOC-3", "VOC-4", "--json");
    expect(spaced.status).toBe(2);
    expect(lastJson(spaced.stderr)).toMatchObject({ code: "validation", message: expect.stringContaining('unexpected argument "VOC-4"') });
    expect(blockers()).toEqual(["VOC-3", "VOC-4"]);
  });

  it("still clears them with --none", () => {
    const result = staple("blocked-by", "VOC-5", "--none", "--json");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ identifier: "VOC-5", unresolvedBlockers: [] });
    expect(blockers()).toEqual([]);
  });
});

describe("staple statuses", () => {
  it("lists the configured statuses with their categories", () => {
    const { status, stdout } = staple("statuses");
    expect(status).toBe(0);
    expect(stdout).toContain("backlog");
    expect(stdout).toContain("unstarted");
    expect(stdout).toContain("In Progress");
  });

  it("--json emits the rows a UI would render", () => {
    const { status, stdout } = staple("statuses", "ls", "--json");
    expect(status).toBe(0);
    const rows = JSON.parse(stdout);
    expect(ids(["statuses", "ls", "--json"])).toEqual([
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "awaiting_approval",
      "done",
      "blocked",
      "cancelled",
    ]);
    expect(rows[0]).toEqual({
      id: "backlog",
      label: "Backlog",
      category: "unstarted",
      sortOrder: 10,
      isBuiltin: true,
    });
  });

  it("adds a status after a named one and prints the full new list", () => {
    const { status, stdout } = staple(
      "statuses",
      "add",
      "needs_qa",
      "--category",
      "review",
      "--after",
      "in_review",
      "--json",
    );
    expect(status).toBe(0);
    expect((JSON.parse(stdout) as Array<{ id: string }>).map((r) => r.id)).toEqual([
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "needs_qa",
      "awaiting_approval",
      "done",
      "blocked",
      "cancelled",
    ]);
  });

  it("refuses an add with no --category, and says what the categories are", () => {
    const { status, stderr } = staple("statuses", "add", "whatever");
    expect(status).toBe(2);
    expect(stderr).toMatch(/--category is required/);
    expect(stderr).toContain("unstarted");
    expect(stderr).toContain("gated");
  });

  it("renames and reorders", () => {
    expect(staple("statuses", "rename", "todo", "--label", "Ready").status).toBe(0);
    expect(
      (JSON.parse(staple("statuses", "ls", "--json").stdout) as Array<{ id: string; label: string }>)
        .find((r) => r.id === "todo")?.label,
    ).toBe("Ready");

    const reorder = staple(
      "statuses",
      "reorder",
      "in_progress,in_review,awaiting_approval,blocked,todo,backlog,done,cancelled",
      "--json",
    );
    expect(reorder.status).toBe(0);
    expect((JSON.parse(reorder.stdout) as Array<{ id: string }>).map((r) => r.id)).toEqual([
      "in_progress",
      "in_review",
      "awaiting_approval",
      "blocked",
      "todo",
      "backlog",
      "done",
      "cancelled",
    ]);
  });

  it("refuses a partial reorder with exit 2 rather than inventing the rest", () => {
    const { status, stderr } = staple("statuses", "reorder", "todo,backlog");
    expect(status).toBe(2);
    expect(stderr).toMatch(/must list every status/);
  });

  it("rm refuses while issues carry the status, then migrates them with --migrate-to", () => {
    expect(staple("statuses", "add", "on_hold", "--category", "blocked").status).toBe(0);
    expect(staple("status", "VOC-3", "on_hold").status).toBe(0);

    const refused = staple("statuses", "rm", "on_hold");
    expect(refused.status).toBe(4); // conflict
    expect(refused.stderr).toMatch(/Pass --migrate-to/);

    const migrated = staple("statuses", "rm", "on_hold", "--migrate-to", "backlog");
    expect(migrated.status).toBe(0);
    expect(migrated.stdout).toContain("moved 1 issue(s) to backlog");
    expect(JSON.parse(staple("show", "VOC-3", "--json").stdout).issue.status).toBe("backlog");
  });

  it("rm refuses to empty a category staple writes into", () => {
    const { status, stderr } = staple("statuses", "rm", "done", "--migrate-to", "cancelled");
    expect(status).toBe(2);
    expect(stderr).toMatch(/only status in the "done" category/);
  });

  it("names the valid subcommands when given a wrong one", () => {
    const { status, stderr } = staple("statuses", "frobnicate");
    expect(status).toBe(2);
    expect(stderr).toMatch(/ls, add, rename, recategorize, reorder, rm/);
  });
});

describe("staple kinds", () => {
  it("lists the seeded vocabulary O1a will consume", () => {
    // The five work kinds, then the two planning sets up in every workspace.
    expect(ids(["kinds", "ls", "--json"])).toEqual(["epic", "task", "bug", "chore", "spike", "idea", "milestone"]);
  });

  it("adds, renames, reorders and removes", () => {
    expect(staple("kinds", "add", "release").status).toBe(0);
    expect(ids(["kinds", "ls", "--json"])).toContain("release");

    expect(staple("kinds", "rename", "release", "--label", "Release").status).toBe(0);
    expect(
      (JSON.parse(staple("kinds", "ls", "--json").stdout) as Array<{ id: string; label: string }>)
        .find((k) => k.id === "release")?.label,
    ).toBe("Release");

    expect(staple("kinds", "reorder", "task,epic,bug,chore,spike,idea,milestone,release").status).toBe(0);
    expect(ids(["kinds", "ls", "--json"])[0]).toBe("task");

    expect(staple("kinds", "rm", "release").status).toBe(0);
    expect(ids(["kinds", "ls", "--json"])).not.toContain("release");
  });

  it("refuses to add a kind the workspace already has", () => {
    const { status, stderr } = staple("kinds", "add", "milestone", "--json");
    expect(status).toBe(5);
    expect(JSON.parse(stderr.trim().split("\n").at(-1)!)).toMatchObject({ code: "duplicate" });
  });

  it("carries each kind's resolved appearance on --json, and leads the human list with its terminal fallback", () => {
    expect(staple("kinds", "add", "research").status).toBe(0);
    const rows = JSON.parse(staple("kinds", "ls", "--json").stdout) as Array<{
      id: string;
      appearance: { source: string; value: string; label: string; fallback: string };
    }>;
    expect(rows.find((k) => k.id === "epic")?.appearance).toEqual({ source: "lucide", value: "layers", label: "Epic", fallback: "◆" });
    expect(rows.find((k) => k.id === "research")?.appearance).toEqual({ source: "none", value: "", label: "Research", fallback: "•" });
    const lines = staple("kinds", "ls").stdout.trim().split("\n");
    expect(lines.find((line) => line.includes(" epic "))).toMatch(/^◆ epic/);
    expect(lines.find((line) => line.includes(" research "))).toMatch(/^• research.*\(custom\)$/);
  });

  /**
   * The kinds that carry a rule (design/milestones.md, design/plan.md): `rm` is refused
   * outright while planning records of them exist, and the refusal names them. Every
   * workspace holds its two default horizons, so neither the milestone nor the idea kind
   * can be removed, not even after an ordinary milestone has given up its dates.
   */
  it("refuses to remove the milestone and idea kinds while the plan's horizons exist", () => {
    expect(staple("milestone", "new", "October cut", "--target", "2026-10-31").status).toBe(0);

    const refused = staple("kinds", "rm", "milestone", "--migrate-to", "task");
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("Cannot remove the milestone kind while planning records Now (VOC-1), Next (VOC-2) still exist.");
    expect(ids(["kinds", "ls", "--json"])).toContain("milestone");

    expect(staple("milestone", "set", "VOC-4", "--target", "none").status).toBe(0);
    expect(staple("kinds", "rm", "milestone", "--migrate-to", "task").status).toBe(2);
    const idea = staple("kinds", "rm", "idea", "--migrate-to", "task");
    expect(idea.status).toBe(2);
    expect(idea.stderr).toContain("Cannot remove the idea kind while planning records Now (VOC-1), Next (VOC-2) still exist.");
    expect(ids(["kinds", "ls", "--json"])).toEqual(expect.arrayContaining(["idea", "milestone"]));
  });

  it("has no categories, and refuses recategorize instead of ignoring it", () => {
    const { status, stderr } = staple("kinds", "recategorize", "task", "--category", "ready");
    expect(status).toBe(2);
    expect(stderr).toMatch(/Kinds have no category/);
  });
});

describe("a configured status is a first-class status everywhere", () => {
  it("is settable, listable and boardable through the ordinary commands", () => {
    expect(staple("statuses", "add", "on_hold", "--category", "blocked").status).toBe(0);
    expect(staple("status", "VOC-3", "on_hold").status).toBe(0);

    // ls prints it, with a glyph chosen by its CATEGORY rather than "?".
    const listed = staple("ls").stdout;
    expect(listed).toContain("on_hold");
    expect(listed).not.toContain("? ");

    // board gives it a column of its own.
    expect(staple("board").stdout).toContain("ON_HOLD (1)");

    // inbox parks it rather than offering it as ready work: `blocked` is not workable.
    const inbox = JSON.parse(staple("inbox", "--json").stdout);
    expect(inbox.blocked.map((i: { identifier: string }) => i.identifier)).toContain("VOC-3");
    expect(inbox.ready).toHaveLength(0);
  });

  /**
   * THE GATE FOLLOWS THE VOCABULARY (STA-143 x STA-140).
   *
   * `staple gate` writes the FIRST status of the `gated` category, never the
   * literal `awaiting_approval`. Proved the only way that means anything: rename
   * the seeded row out of existence first, so a `gate` that still carried a
   * string literal would write a status this workspace does not have.
   *
   * The direct write is refused in the same breath, and for the same reason it
   * is refused for the built-in id: the boundary is the CATEGORY. A gate carries
   * WHO must approve, and a status cannot.
   */
  it("gates into the workspace's OWN gated status, and still refuses a direct write", () => {
    expect(staple("statuses", "add", "signoff", "--category", "gated").status).toBe(0);
    expect(
      staple("statuses", "rm", "awaiting_approval", "--migrate-to", "signoff").status,
    ).toBe(0);
    expect(ids(["statuses", "ls", "--json"])).not.toContain("awaiting_approval");

    // A parent with a child — the shape a gate needs.
    expect(staple("new", "Child", "--parent", "VOC-3").status).toBe(0);
    expect(staple("gate", "VOC-3", "--owner", "VP").status).toBe(0);

    const shown = staple("show", "VOC-3", "--json").stdout;
    expect(JSON.parse(shown).issue.status).toBe("signoff");

    // Queued, not blocked, and never ready.
    const inbox = JSON.parse(staple("inbox", "--json").stdout);
    expect(inbox.queued.map((i: { identifier: string }) => i.identifier)).toContain("VOC-3");
    expect(inbox.ready.map((i: { identifier: string }) => i.identifier)).not.toContain("VOC-3");

    // And the boundary holds for the configured id exactly as for the built-in one.
    const direct = staple("status", "VOC-4", "signoff");
    expect(direct.status).toBe(2);
    expect(direct.stderr).toMatch(/staple gate/);
  });

  it("refuses a status the workspace does not configure, naming the ones it has", () => {
    const { status, stderr } = staple("status", "VOC-3", "shipped");
    expect(status).toBe(2);
    expect(stderr).toMatch(/Unknown status "shipped"/);
    expect(stderr).toContain("in_progress");
  });
});
