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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

afterEach(() => removeDir(home));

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
