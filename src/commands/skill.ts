/**
 * `staple skill status|install|update`: the bundled agent skill in this computer's harnesses.
 * The rules about what may be written are in `core/updates/skills.ts`; this prints them.
 * `install` and `update` preview and exit 2 without `--yes`, and never prompt.
 */
import { readFileSync } from "node:fs";
import { parseArgs, stripVTControlCharacters } from "node:util";
import {
  HARNESSES,
  applySkillUpdates,
  diffSkill,
  discoverSkills,
  planSkillUpdates,
  type Harness,
  type SkillApplyResult,
  type SkillDiff,
  type SkillPlanItem,
  type SkillPlanOptions,
} from "../core/updates/skills.js";
import { StapleError } from "../core/types.js";
import { EXIT_CODES } from "./exit-codes.js";

const USAGE =
  "usage: staple skill status [--json]\n" +
  "       staple skill install [--harness claude|codex|agents|all] [--yes] [--json]\n" +
  "       staple skill update [--replace-modified] [--yes] [--json]";

const HARNESS_LABELS: Record<Harness, string> = { claude: "Claude Code", codex: "Codex", agents: "Shared agents" };

const ACTION_LABELS: Record<SkillPlanItem["action"], string> = {
  will_update: "update",
  will_install: "install",
  already_current: "current",
  kept_modified: "keep",
  untouched_foreign: "leave",
  blocked_conflict: "blocked",
};

const print = (line: string): void => console.log(stripVTControlCharacters(line));

const row = (label: string, harness: Harness, path: string, reason: string): string =>
  `  ${label.padEnd(10)} ${HARNESS_LABELS[harness].padEnd(14)} ${path}\n${" ".repeat(13)}${reason}`;

function harnessesFrom(value = "all"): readonly Harness[] {
  if (value === "all") return HARNESSES;
  const harness = HARNESSES.find((name) => name === value);
  if (harness === undefined) {
    throw new StapleError("validation", `--harness must be one of ${HARNESSES.join(", ")} or all, got "${value}".`);
  }
  return [harness];
}

/** The changed lines with two lines of context; a gap in the numbering prints as "...". */
function printDiff(diff: SkillDiff): void {
  print(`\nReplacing ${diff.path} would remove ${diff.removed} line(s) and add ${diff.added}:`);
  const near = (index: number) => diff.lines.slice(Math.max(0, index - 2), index + 3).some((line) => line.kind !== "same");
  let skipped = false;
  for (const [index, line] of diff.lines.entries()) {
    if (!near(index)) {
      skipped = true;
      continue;
    }
    if (skipped) print("    ...");
    skipped = false;
    print(`  ${line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "} ${line.text}`);
  }
}

function printStatus(json: boolean): void {
  const found = discoverSkills();
  if (json) {
    console.log(JSON.stringify(found));
    return;
  }
  print(`Bundled skill: Staple ${found.bundled.version}`);
  for (const root of found.roots) {
    const skills = found.skills.filter((skill) => skill.harness === root.harness);
    if (skills.length === 0) print(row("none", root.harness, root.path, `no Staple skill (directory ${root.state})`));
    for (const skill of skills) {
      const version = skill.version === null ? "" : `, version ${skill.version}`;
      print(row(skill.classification, skill.harness, skill.path, `${skill.reason}${version}; ${skill.current ? "matches" : "differs from"} the bundled skill`));
    }
  }
  if (found.repoLocal.length > 0) {
    print("\nIn registered repositories (read-only, Staple never changes these):");
    for (const skill of found.repoLocal) {
      print(row("repository", skill.harness, skill.path, `${skill.current ? "matches" : "differs from"} the bundled skill`));
    }
  }
}

function printPreview(sub: "install" | "update", options: SkillPlanOptions, json: boolean): void {
  const { bundled, items } = planSkillUpdates(options);
  const modified = items.filter((item) => item.classification === "modified");
  const content = modified.length > 0 ? readFileSync(bundled.path, "utf8") : "";
  const diffs = modified.map((item) => diffSkill(item.path, content));
  if (json) {
    console.log(JSON.stringify({ previewOnly: true, bundled, items, diffs }));
  } else {
    print(`Bundled skill: Staple ${bundled.version}`);
    for (const item of items) print(row(ACTION_LABELS[item.action], item.harness, item.path, item.reason + (item.backup ? "; backed up first" : "")));
    if (items.length === 0) print("  No Staple skill found. `staple skill install` adds it.");
    for (const diff of diffs) printDiff(diff);
    if (items.some((item) => item.action === "kept_modified")) {
      print("\nModified skills are kept. `staple skill update --replace-modified` backs them up and replaces them.");
    }
    console.error(`\nNothing was written. Re-run staple skill ${sub} with --yes to apply.`);
  }
  process.exitCode = EXIT_CODES.validation;
}

const refused = (result: SkillApplyResult): boolean =>
  result.action === "untouched_foreign" || result.action === "blocked_conflict";

function apply(sub: "install" | "update", options: SkillPlanOptions, json: boolean): void {
  const report = applySkillUpdates(options);
  if (json) {
    console.log(JSON.stringify({ previewOnly: false, ...report }));
  } else {
    for (const result of report.results) {
      const label = result.outcome === "unchanged" ? ACTION_LABELS[result.action] : result.outcome;
      print(row(label, result.harness, result.path, result.error ?? result.reason));
      if (result.backupPath !== null) print(`${" ".repeat(13)}backup: ${result.backupPath}`);
    }
    if (report.results.length === 0) print("No Staple skill found. `staple skill install` adds it.");
    print(report.reminder);
  }
  if (report.results.some((result) => result.outcome === "failed")) process.exitCode = 1;
  // An install names where the skill should go, so leaving one of them alone is not a success.
  else if (sub === "install" && report.results.some(refused)) process.exitCode = EXIT_CODES.conflict;
}

export function runSkillCommand(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      harness: { type: "string" },
      "replace-modified": { type: "boolean" },
      yes: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const [sub = "status", ...extra] = positionals;
  if (extra.length > 0) throw new StapleError("validation", `Unexpected argument "${extra[0]}".\n${USAGE}`);
  if (values.harness !== undefined && sub !== "install") throw new StapleError("validation", `--harness belongs to staple skill install.\n${USAGE}`);
  if (values["replace-modified"] && sub !== "update") throw new StapleError("validation", `--replace-modified belongs to staple skill update.\n${USAGE}`);
  const json = values.json === true;

  switch (sub) {
    case "status":
      if (values.yes) throw new StapleError("validation", `staple skill status takes no --yes.\n${USAGE}`);
      printStatus(json);
      break;
    case "install":
    case "update": {
      const options: SkillPlanOptions =
        sub === "install"
          ? { install: true, harnesses: harnessesFrom(values.harness) }
          : { replaceModified: values["replace-modified"] === true };
      if (values.yes) apply(sub, options, json);
      else printPreview(sub, options, json);
      break;
    }
    default:
      throw new StapleError("validation", `Unknown skill subcommand "${sub}".\n${USAGE}`);
  }
}
