/**
 * The bundled agent skill on a computer: what each copy is classified as, and what an update
 * may write. Every case runs in a scratch home; the real one is never read or written.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SKILL_RESTART_REMINDER,
  applySkillUpdates,
  diffSkill,
  discoverSkills,
  planSkillUpdates,
  type SkillPlanOptions,
} from "../src/core/updates/skills.js";
import { initWorkspace } from "../src/core/workspace.js";
import { REPO_ROOT, diskTree, removeDir, runCliAt, tempDir } from "./fixtures/characterize-support.js";

/** Something else on the computer acting between two of the update's own steps, once. */
const meanwhile = vi.hoisted(() => ({ at: (_call: string, _path: string): boolean => false, act: (): void => undefined }));

vi.mock("node:fs", async (importActual) => {
  const fs = await importActual<typeof import("node:fs")>();
  const step = (call: string, path: unknown): void => {
    if (!meanwhile.at(call, String(path))) return;
    meanwhile.at = () => false;
    meanwhile.act();
  };
  return {
    ...fs,
    accessSync: (...args: Parameters<typeof fs.accessSync>) => {
      fs.accessSync(...args);
      step("access", args[0]);
    },
    mkdirSync: (...args: Parameters<typeof fs.mkdirSync>) => {
      step("mkdir", args[0]);
      return fs.mkdirSync(...args);
    },
  };
});

const skillText = (body: string, name = "staple") => `---\nname: ${name}\ndescription: Track work.\n---\n\n${body}\n`;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

const BUNDLED = skillText("new rules");
const RELEASED = skillText("old rules");
const EDITED = skillText("old rules\nmy own rule");
const CUSTOM = skillText("a skill someone else wrote");

let home: string;
let claude: string;
let codex: string;
let agents: string;
let options: SkillPlanOptions;

beforeEach(() => {
  home = tempDir("skills-home");
  claude = join(home, ".claude", "skills");
  codex = join(home, ".codex", "skills");
  agents = join(home, ".agents", "skills");
  const bundledSkillPath = join(home, "bundled.md");
  writeFileSync(bundledSkillPath, BUNDLED);
  options = { homeDir: home, bundledSkillPath, releasedSkillHashes: [hash(RELEASED)], workspacePaths: [] };
});

afterEach(() => {
  meanwhile.at = () => false;
  removeDir(home);
});

/** Write a skill directory; `marker` is the content Staple is recorded as having installed. */
function put(root: string, name: string, content: string, marker?: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
  if (marker !== undefined) {
    writeFileSync(join(dir, ".staple-skill.json"), JSON.stringify({ schemaVersion: 1, version: "0.5.0", sha256: hash(marker), managedBy: "staple" }));
  }
  return dir;
}

const read = (dir: string, file = "SKILL.md") => readFileSync(join(dir, file), "utf8");
const classes = () => discoverSkills(options).skills.map((skill) => [skill.path, skill.classification]);
const actions = (extra: SkillPlanOptions = {}) => planSkillUpdates({ ...options, ...extra }).items.map((item) => item.action);

describe("discovery and classification", () => {
  it("tells managed, modified and adoptable apart by marker and content", () => {
    const managed = put(claude, "staple", RELEASED, RELEASED);
    const modified = put(codex, "staple", EDITED, RELEASED);
    const adoptable = put(agents, "staple", RELEASED);
    expect(classes()).toEqual([[managed, "managed"], [modified, "modified"], [adoptable, "adoptable"]]);
    expect(discoverSkills(options).skills[0]).toMatchObject({ version: "0.5.0", current: false, sha256: hash(RELEASED) });
    expect(actions()).toEqual(["will_update", "kept_modified", "will_update"]);
  });

  it("keeps a skill whose marker cannot be read, as modified", () => {
    const dir = put(claude, "staple", RELEASED);
    writeFileSync(join(dir, ".staple-skill.json"), "{ not json");
    expect(classes()).toEqual([[dir, "modified"]]);
  });

  it("calls an unmarked skill Staple never released foreign", () => {
    const dir = put(claude, "staple", CUSTOM);
    expect(classes()).toEqual([[dir, "foreign"]]);
    expect(actions({ replaceModified: true })).toEqual(["untouched_foreign"]);
  });

  it.skipIf(process.getuid?.() === 0)("calls a read-only skill foreign, marker or not", () => {
    const dir = put(claude, "staple", RELEASED, RELEASED);
    chmodSync(join(dir, "SKILL.md"), 0o444);
    expect(classes()).toEqual([[dir, "foreign"]]);
  });

  it.each([
    ["the skill directory", (real: string) => symlinkSync(real, join(claude, "Staple")), () => mkdirSync(claude, { recursive: true })],
    ["SKILL.md", (real: string) => symlinkSync(join(real, "SKILL.md"), join(claude, "Staple", "SKILL.md")), () => mkdirSync(join(claude, "Staple"), { recursive: true })],
    ["the skills directory", (real: string) => symlinkSync(join(real, ".."), claude), () => mkdirSync(join(home, ".claude"), { recursive: true })],
    ["the harness directory", (real: string) => symlinkSync(join(real, "..", ".."), join(home, ".claude")), () => undefined],
  ])("leaves a skill linked through %s alone, target included, under every flag", (_what, link, prepare) => {
    // Everything else says Staple owns it: only the link makes it foreign.
    const real = put(join(home, "shared", "skills"), "Staple", RELEASED, RELEASED);
    prepare();
    link(real);
    expect(classes()).toEqual([[join(claude, "Staple"), "foreign"]]);

    const before = diskTree(home);
    const report = applySkillUpdates({ ...options, harnesses: ["claude"], install: true, replaceModified: true });
    expect(report.results.map((result) => [result.action, result.outcome])).toEqual([["untouched_foreign", "unchanged"]]);
    expect(read(real)).toBe(RELEASED);
    expect(diskTree(home)).toEqual(before);
  });

  it("reports two Staple skills in one root as a conflict and touches neither", () => {
    // `staple/` beside `Staple/` needs a case-sensitive filesystem; any two names conflict alike.
    const probe = put(claude, "staple", RELEASED, RELEASED);
    const second = existsSync(join(claude, "Staple")) ? "tracker" : "Staple";
    const other = put(claude, second, RELEASED);
    expect(classes().sort()).toEqual([[other, "conflict"], [probe, "conflict"]].sort());
    const report = applySkillUpdates({ ...options, install: true, harnesses: ["claude"], replaceModified: true });
    expect(report.results.map((result) => result.action)).toEqual(["blocked_conflict", "blocked_conflict"]);
    expect([read(probe), read(other)]).toEqual([RELEASED, RELEASED]);
  });

  it("finds the skill by its frontmatter name, not its directory", () => {
    const found = put(claude, "my-tracker", '---\r\nname: "Staple"  # the tracker\r\n---\r\nbody\r\n');
    put(claude, "staple-helper", skillText("other", "staple-helper"));
    put(claude, "nested", "---\nmetadata:\n  name: staple\n---\nbody\n");
    put(claude, "prose", "# Notes\n\nname: staple\n");
    expect(classes()).toEqual([[found, "foreign"]]);
  });

  it("follows CLAUDE_CONFIG_DIR and CODEX_HOME", () => {
    const env = { CLAUDE_CONFIG_DIR: join(home, "work"), CODEX_HOME: join(home, "cx") };
    expect(discoverSkills({ ...options, env }).roots.map((root) => root.path)).toEqual([
      join(home, "work", "skills"), join(home, "cx", "skills"), agents,
    ]);
  });

  it.each(["CLAUDE_CONFIG_DIR", "CODEX_HOME"])("leaves a skill alone when a directory in the middle of %s is a link", (variable) => {
    const real = put(join(home, "elsewhere", "harness", "skills"), "staple", RELEASED, RELEASED);
    symlinkSync(join(home, "elsewhere"), join(home, "profile"));
    const harness = variable === "CODEX_HOME" ? "codex" as const : "claude" as const;
    const scoped = { ...options, env: { [variable]: join(home, "profile", "harness") }, harnesses: [harness], install: true, replaceModified: true };
    expect(discoverSkills(scoped).roots.find((root) => root.harness === harness)!.state).toBe("linked");
    expect(applySkillUpdates(scoped).results).toMatchObject([{ action: "untouched_foreign", classification: "foreign", outcome: "unchanged" }]);
    expect(read(real)).toBe(RELEASED);

    // Nor is anything created through it.
    const missing = { ...scoped, env: { [variable]: join(home, "profile", "new", "harness") } };
    expect(applySkillUpdates(missing).results).toMatchObject([{ action: "untouched_foreign", outcome: "unchanged" }]);
    expect(readdirSync(join(home, "elsewhere"))).toEqual(["harness"]);
  });

  it("does not count a link above both the home and the harness directory", () => {
    const user = join(home, "real", "user");
    put(join(home, "real", "work", "skills"), "staple", RELEASED, RELEASED);
    mkdirSync(user, { recursive: true });
    symlinkSync(join(home, "real"), join(home, "var"));
    const scoped = { ...options, homeDir: join(home, "var", "user"), env: { CLAUDE_CONFIG_DIR: join(home, "var", "work") } };
    expect(discoverSkills(scoped).skills).toMatchObject([{ classification: "managed" }]);
  });

  it("calls a root under a file unwritable, and refuses to install there", () => {
    writeFileSync(join(home, ".claude"), "not a directory");
    expect(discoverSkills(options).roots[0]!.state).toBe("unwritable");
    expect(actions({ harnesses: ["claude"], install: true })).toEqual(["untouched_foreign"]);
  });

  it.skipIf(process.getuid?.() === 0)("judges a missing root by the deepest directory that exists", () => {
    const locked = join(home, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o555);
    const env = { CLAUDE_CONFIG_DIR: join(locked, "a", "b"), CODEX_HOME: join(home, "a", "b") };
    expect(discoverSkills({ ...options, env }).roots.map((root) => root.state)).toEqual(["unwritable", "missing", "missing"]);
  });

  it.each([["a trailing slash", (dir: string) => `${dir}/`], ["a relative path", (dir: string) => `${relative(process.cwd(), dir)}/.`]])(
    "reads a home given with %s as the same home",
    (_what, spell) => {
      const dir = put(agents, "staple", EDITED, RELEASED);
      const scoped = { ...options, homeDir: spell(home), env: { CODEX_HOME: join(home, ".agents") }, workspacePaths: [home] };
      // One shared directory is one item, the home's own roots are not repository ones, and a path chosen matches.
      expect(discoverSkills(scoped).repoLocal).toEqual([]);
      expect(discoverSkills(scoped).roots.map((root) => root.path)).toEqual([claude, agents, agents]);
      expect(applySkillUpdates({ ...scoped, replaceModified: [`${dir}/`] }).results).toMatchObject([{ path: dir, outcome: "updated" }]);
    },
  );

  it("recognizes every released skill by the hashes the package carries", () => {
    const history = JSON.parse(readFileSync(join(REPO_ROOT, "release-notes", "history.json"), "utf8")) as Record<string, { skillSha256: string }>;
    const bundled = readFileSync(join(REPO_ROOT, "skills", "staple", "SKILL.md"), "utf8");
    put(claude, "staple", bundled);
    const found = discoverSkills({ homeDir: home, workspacePaths: [] });
    expect(found.skills[0]).toMatchObject({ classification: "adoptable", current: true });
    expect(Object.keys(history).length).toBeGreaterThan(0);
    // A released hash is what makes the difference: the same file is foreign without it.
    put(codex, "staple", RELEASED);
    expect(discoverSkills({ homeDir: home, workspacePaths: [] }).skills[1]!.classification).toBe("foreign");
  });
});

describe("planning and applying", () => {
  it("plans the same thing twice and writes nothing", () => {
    put(claude, "staple", RELEASED, RELEASED);
    put(codex, "staple", EDITED, RELEASED);
    const before = diskTree(home);
    const plan = planSkillUpdates({ ...options, install: true, replaceModified: true });
    expect(plan.items.map((item) => [item.action, item.backup])).toEqual([["will_update", false], ["will_update", true], ["will_install", false]]);
    expect(planSkillUpdates({ ...options, install: true, replaceModified: true })).toEqual(plan);
    expect(diskTree(home)).toEqual(before);
  });

  it("updates a differently cased directory in place, keeping the files beside the skill", () => {
    const dir = put(claude, "Staple", RELEASED, RELEASED);
    writeFileSync(join(dir, "notes.md"), "mine");
    const report = applySkillUpdates(options);
    expect(report.results).toMatchObject([{ path: dir, outcome: "updated", backupPath: null }]);
    expect(report.reminder).toBe(SKILL_RESTART_REMINDER);
    expect(readdirSync(claude)).toEqual(["Staple"]);
    expect(readdirSync(dir).sort()).toEqual([".staple-skill.json", "SKILL.md", "notes.md"]);
    expect(read(dir)).toBe(BUNDLED);
    expect(JSON.parse(read(dir, ".staple-skill.json"))).toEqual({
      schemaVersion: 1,
      version: report.bundled.version,
      sha256: hash(BUNDLED),
      installedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      managedBy: "staple",
    });
    expect(actions()).toEqual(["already_current"]);
  });

  it("adopts a released copy, and one that is already current", () => {
    const old = put(claude, "staple", RELEASED);
    const current = put(codex, "staple", BUNDLED);
    applySkillUpdates(options);
    expect([read(old), read(current)]).toEqual([BUNDLED, BUNDLED]);
    expect(classes()).toEqual([[old, "managed"], [current, "managed"]]);
  });

  it("keeps a modified skill by default, and backs it up before replacing it", () => {
    const dir = put(claude, "staple", EDITED, RELEASED);
    expect(applySkillUpdates(options).results).toMatchObject([{ action: "kept_modified", outcome: "unchanged", backupPath: null }]);
    expect(read(dir)).toBe(EDITED);

    const [result] = applySkillUpdates({ ...options, replaceModified: true }).results;
    expect(result).toMatchObject({ outcome: "updated", classification: "modified" });
    expect(result!.backupPath).toMatch(/SKILL\.md\.bak-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
    expect(readFileSync(result!.backupPath!, "utf8")).toBe(EDITED);
    expect(read(dir)).toBe(BUNDLED);
    expect(classes()).toEqual([[dir, "managed"]]);
  });

  it("never overwrites an earlier backup", () => {
    const dir = put(claude, "staple", EDITED, RELEASED);
    const backups = [1, 2, 3].map((n) => {
      writeFileSync(join(dir, "SKILL.md"), `${EDITED}edit ${n}\n`);
      return applySkillUpdates({ ...options, replaceModified: true }).results[0]!.backupPath!;
    });
    expect(new Set(backups).size).toBe(3);
    expect(backups.map((path) => readFileSync(path, "utf8"))).toEqual([1, 2, 3].map((n) => `${EDITED}edit ${n}\n`));
  });

  it("replaces only the modified skills chosen by path", () => {
    const chosen = put(claude, "staple", EDITED, RELEASED);
    const other = put(codex, "staple", EDITED, RELEASED);
    applySkillUpdates({ ...options, replaceModified: [chosen] });
    expect([read(chosen), read(other)]).toEqual([BUNDLED, EDITED]);
  });

  it("installs into a missing root, and refuses a name something else holds", () => {
    mkdirSync(join(codex, "STAPLE"), { recursive: true });
    const report = applySkillUpdates({ ...options, install: true, harnesses: ["claude", "codex"] });
    expect(report.results.map((result) => [result.path, result.action, result.outcome])).toEqual([
      [join(claude, "staple"), "will_install", "installed"],
      [join(codex, "STAPLE"), "untouched_foreign", "unchanged"],
    ]);
    expect(read(join(claude, "staple"))).toBe(BUNDLED);
    expect(readdirSync(claude)).toEqual(["staple"]);
    expect(readdirSync(join(codex, "STAPLE"))).toEqual([]);
    expect(existsSync(agents)).toBe(false);
  });

  it("ignores the staging directory of an update that was killed", () => {
    const dir = put(claude, "staple", RELEASED, RELEASED);
    put(claude, ".staple-skill-0123456789ab", BUNDLED, BUNDLED);
    expect(classes()).toEqual([[dir, "managed"]]);
  });
});

describe("a location that changes while it is being updated", () => {
  const LATE_EDIT = skillText("written a moment ago");
  /** Move `path` away and leave a link to it: the bytes are the same, only the way there changed. */
  const swapForLink = (path: string): void => {
    renameSync(path, join(home, "moved"));
    symlinkSync(join(home, "moved"), path);
  };
  const windows: Array<[string, (call: string, path: string) => boolean]> = [
    ["after planning", (call, path) => call === "access" && path.endsWith("SKILL.md")],
    ["while staging", (call, path) => call === "mkdir" && path.includes(".staple-skill-")],
  ];
  const kinds: Array<[string, string, string | undefined]> = [
    ["managed", RELEASED, RELEASED],
    ["adoptable", RELEASED, undefined],
    ["modified", EDITED, RELEASED],
  ];
  const changes: Array<[string, (dir: string) => void, RegExp, string | null]> = [
    ["an edit", (dir) => writeFileSync(join(dir, "SKILL.md"), LATE_EDIT), /SKILL\.md changed/, LATE_EDIT],
    ["a linked SKILL.md", (dir) => swapForLink(join(dir, "SKILL.md")), /SKILL\.md became a symlink/, null],
    ["a linked skill directory", (dir) => swapForLink(dir), /staple became a symlink/, null],
    ["a linked harness directory", () => swapForLink(join(home, ".claude")), /\.claude became a symlink/, null],
  ];
  const cases = windows.flatMap(([when, at]) =>
    kinds.flatMap(([kind, content, marker]) =>
      changes.map(([what, change, error, left]) => ({ when, at, kind, content, marker, what, change, error, left: left ?? content })),
    ),
  );

  it.each(cases)("refuses $what $when, for a skill that was $kind", ({ at, content, marker, change, error, left }) => {
    const dir = put(claude, "staple", content, marker);
    const markerBefore = marker === undefined ? null : read(dir, ".staple-skill.json");
    meanwhile.at = at;
    meanwhile.act = () => change(dir);
    const [result] = applySkillUpdates({ ...options, replaceModified: true }).results;
    expect(result).toMatchObject({ action: "will_update", outcome: "failed", backupPath: null, error: expect.stringMatching(error) });
    // Read through whatever is there now: the content is the other writer's, and nothing was left behind.
    expect(read(dir)).toBe(left);
    expect(existsSync(join(dir, ".staple-skill.json")) ? read(dir, ".staple-skill.json") : null).toBe(markerBefore);
    expect(readdirSync(claude)).toEqual(["staple"]);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-"))).toEqual([]);
  });

  it.each(windows)("refuses a linked marker %s", (_when, at) => {
    const dir = put(claude, "staple", RELEASED, RELEASED);
    meanwhile.at = at;
    meanwhile.act = () => swapForLink(join(dir, ".staple-skill.json"));
    expect(applySkillUpdates(options).results).toMatchObject([{ outcome: "failed", error: expect.stringContaining("became a symlink") }]);
    expect(read(dir)).toBe(RELEASED);
  });

  it.each(["staple", "Staple"])("does not install over a %s that appeared meanwhile", (name) => {
    meanwhile.at = (call, path) => call === "mkdir" && path.includes(".staple-skill-");
    meanwhile.act = () => void put(claude, name, CUSTOM);
    const report = applySkillUpdates({ ...options, install: true, harnesses: ["claude"] });
    expect(report.results).toMatchObject([{ action: "will_install", outcome: "failed", error: expect.stringContaining("appeared") }]);
    expect(readdirSync(claude)).toEqual([name]);
    expect(read(join(claude, name))).toBe(CUSTOM);
  });

  it("does not install through a harness directory that became a link", () => {
    mkdirSync(join(home, ".claude"));
    meanwhile.at = (call, path) => call === "mkdir" && path === claude;
    meanwhile.act = () => swapForLink(join(home, ".claude"));
    const report = applySkillUpdates({ ...options, install: true, harnesses: ["claude"] });
    expect(report.results).toMatchObject([{ outcome: "failed", error: expect.stringContaining("became a symlink") }]);
    expect(readdirSync(claude)).toEqual([]);
  });
});

describe("diffSkill", () => {
  it("lists what replacing a skill removes and adds, and writes nothing", () => {
    const dir = put(claude, "staple", EDITED, RELEASED);
    const before = diskTree(home);
    const diff = diffSkill(dir, BUNDLED);
    expect(diff).toMatchObject({ path: join(dir, "SKILL.md"), identical: false, added: 1, removed: 2 });
    expect(diff.lines.filter((line) => line.kind !== "same")).toEqual([
      { kind: "remove", oldNo: 6, newNo: null, text: "old rules" },
      { kind: "remove", oldNo: 7, newNo: null, text: "my own rule" },
      { kind: "add", oldNo: null, newNo: 6, text: "new rules" },
    ]);
    expect(diffSkill(join(dir, "SKILL.md"), EDITED)).toMatchObject({ identical: true, added: 0, removed: 0 });
    expect(diskTree(home)).toEqual(before);
  });
});

describe("skills inside repositories", () => {
  it("lists them read-only and never changes them", () => {
    const repo = join(home, "repo");
    const local = put(join(repo, ".claude", "skills"), "staple", RELEASED, RELEASED);
    // The home folder as a workspace: its harness directories are the global ones.
    const scoped = { ...options, workspacePaths: [repo, home] };
    put(claude, "staple", RELEASED, RELEASED);
    expect(discoverSkills(scoped).repoLocal).toEqual([
      { workspace: repo, harness: "claude", path: local, sha256: hash(RELEASED), current: false, readOnly: true },
    ]);
    const before = diskTree(repo);
    const report = applySkillUpdates({ ...scoped, install: true, replaceModified: true });
    expect(report.results.every((result) => !result.path.startsWith(repo))).toBe(true);
    expect(read(local)).toBe(RELEASED);
    expect(diskTree(repo)).toEqual(before);
  });
});

describe("staple skill", () => {
  const env = () => ({ HOME: home, STAPLE_HOME: join(home, ".staple"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" });
  const cli = (...args: string[]) => runCliAt(home, ["skill", ...args], env());
  const shipped = readFileSync(join(REPO_ROOT, "skills", "staple", "SKILL.md"), "utf8");

  it("status is read-only, and finds the skills of registered repositories", () => {
    const repo = join(home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    const saved = process.env.STAPLE_HOME;
    process.env.STAPLE_HOME = join(home, ".staple");
    try {
      initWorkspace({ dir: repo, slug: "repo" }).store.db.close();
    } finally {
      process.env.STAPLE_HOME = saved;
    }
    const local = put(join(repo, ".agents", "skills"), "staple", shipped);
    const dir = put(claude, "staple", shipped);

    const result = cli("status", "--json");
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(Object.keys(report)).toEqual(["bundled", "roots", "skills", "repoLocal"]);
    expect(report.bundled).toMatchObject({ sha256: hash(shipped), version: expect.any(String) });
    expect(report.skills).toMatchObject([{ harness: "claude", path: dir, classification: "adoptable", current: true }]);
    expect(report.repoLocal).toMatchObject([{ workspace: repo, harness: "agents", path: local, readOnly: true }]);
    expect(existsSync(join(dir, ".staple-skill.json"))).toBe(false);

    const text = cli();
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("adoptable");
    expect(text.stdout).toContain("read-only");
  });

  it("install previews with exit 2, then installs with --yes only where asked", () => {
    const before = diskTree(home);
    const preview = cli("install", "--harness", "codex", "--json");
    expect(preview.status).toBe(2);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      previewOnly: true, items: [{ action: "will_install", harness: "codex", path: join(codex, "staple") }], diffs: [],
    });
    const text = cli("install");
    expect(text.status).toBe(2);
    expect(text.stderr).toContain("Nothing was written");
    expect(diskTree(home)).toEqual(before);

    const applied = cli("install", "--harness", "codex", "--yes", "--json");
    expect(applied.status, applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout)).toMatchObject({
      previewOnly: false, results: [{ outcome: "installed", backupPath: null, error: null }], reminder: SKILL_RESTART_REMINDER,
    });
    expect(read(join(codex, "staple"))).toBe(shipped);
    expect([existsSync(claude), existsSync(agents)]).toEqual([false, false]);
  });

  it("install leaves a linked skill alone and exits 4", () => {
    const real = put(join(home, "shared"), "staple", RELEASED);
    mkdirSync(claude, { recursive: true });
    symlinkSync(real, join(claude, "staple"));
    const result = cli("install", "--harness", "claude", "--yes");
    expect(result.status).toBe(4);
    expect(result.stdout).toContain("symlink");
    expect(lstatSync(join(claude, "staple")).isSymbolicLink()).toBe(true);
    expect(read(real)).toBe(RELEASED);
  });

  it("update previews the differences, keeps an edited skill, and backs it up on request", () => {
    const dir = put(claude, "staple", EDITED, RELEASED);
    const preview = cli("update");
    expect(preview.status).toBe(2);
    expect(preview.stdout).toContain("- my own rule");
    expect(JSON.parse(cli("update", "--json").stdout)).toMatchObject({
      previewOnly: true, items: [{ action: "kept_modified" }], diffs: [{ path: join(dir, "SKILL.md"), identical: false }],
    });

    const kept = cli("update", "--yes");
    expect(kept.status, kept.stderr).toBe(0);
    expect(read(dir)).toBe(EDITED);

    const replaced = cli("update", "--replace-modified", "--yes");
    expect(replaced.status, replaced.stderr).toBe(0);
    expect(replaced.stdout).toContain(SKILL_RESTART_REMINDER);
    const backup = /backup: (.*)/.exec(replaced.stdout)![1]!;
    expect(readFileSync(backup, "utf8")).toBe(EDITED);
    expect(read(dir)).toBe(shipped);
  });

  it("refuses flags and words that belong elsewhere", () => {
    for (const args of [["bogus"], ["update", "--harness", "claude"], ["install", "--replace-modified"], ["install", "--harness", "x", "--yes"], ["status", "extra"]]) {
      const result = cli(...args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stderr).toContain("error(validation)");
    }
  });
});
