/**
 * `staple labs`: the experiments a person can turn on before they are part of Staple for
 * everybody (core/labs-registry.ts).
 *
 *   labs [ls] [--ws W] [--json]
 *   labs on|off|reset <id> [--ws W] --person [--json]
 *
 * The listing is the report `GET /api/labs` serves (core/labs-report.ts), for this computer and
 * the workspace this command resolves to. A write goes to the flag's own store: a workspace flag
 * to that workspace's `labs.<id>` setting (synced, recorded under the person's name), a computer
 * flag to this computer's `config.json` (never synced). Turning an experiment on or off is the
 * person's, so a write needs `--person`; a computer flag also takes a person at an interactive
 * terminal. An agent reads flags here, with `get_setting` and in `show_about`, and never sets them.
 */
import { parseArgs } from "node:util";
import { stapleHome } from "../config/home.js";
import { labsReport, setLabFlag, type LabFlagReport, type LabsReport } from "../core/labs-report.js";
import { labFlag } from "../core/labs-registry.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";
import { configuredHumanName } from "../mcp-view-actions.js";
import { isInteractive } from "../onboarding/prompts.js";

export const LABS_HELP = `staple labs [ls] [--ws W] [--json]
  Every experiment this staple has, on this computer and in this workspace: whether it is
  on, where that came from (default, workspace, config, or env for STAPLE_LABS), who last
  changed it, and what turning it off keeps. Experiments are off until a person turns them
  on, and turning one off never deletes what it made. Entries of STAPLE_LABS this staple
  does not apply are listed too.

staple labs on|off <id> [--ws W] --person
staple labs reset <id> [--ws W] --person
  Turn an experiment on or off, or back to its default. A workspace experiment is a
  setting of that workspace: it syncs to every device and member, and is recorded under
  your name (needs humanName). A computer experiment stays in this computer's config.json
  and takes no --ws. Only a person turns experiments on or off: --person says you are one
  (a computer experiment also takes a person at an interactive terminal). Agents read
  experiments and never toggle them.
  --ws W    the workspace a workspace experiment is changed in
  --json    the report, or the one experiment changed, as JSON`;

export function runLabsCommand(rest: string[]): void {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      person: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [sub = "ls", id, extra] = positionals;
  if (values.help === true || sub === "help") return console.log(LABS_HELP);
  const home = stapleHome();

  if (sub === "ls") {
    if (id !== undefined) throw new StapleError("validation", `staple labs ls takes no id; to change one run \`staple labs on|off ${id} --person\`.`);
    if (values.person) throw new StapleError("validation", "--person applies to staple labs on, off and reset; a listing changes nothing.");
    const report = labsReport({ home, workspaces: listedWorkspace(values) });
    if (values.json) return console.log(JSON.stringify(report));
    return printReport(report);
  }

  if (sub !== "on" && sub !== "off" && sub !== "reset") {
    throw new StapleError("validation", `Unknown labs subcommand "${sub}". Use: ls, on, off, reset (staple labs --help)`);
  }
  if (!id?.trim()) throw new StapleError("validation", `usage: staple labs ${sub} <id> [--ws W] --person`);
  if (extra !== undefined) throw new StapleError("validation", `staple labs ${sub} takes one id; got "${extra}" too.`);
  const flag = labFlag(id);
  if (flag?.scope === "computer" && (values.ws !== undefined || values.db !== undefined)) {
    throw new StapleError("validation", `"${id}" is a computer experiment: it lives in this computer's config.json, so --ws and --db do not apply.`, { flag: id });
  }

  let actor: string | null = null;
  let person = values.person === true;
  if (flag?.scope === "workspace" && person) {
    actor = configuredHumanName();
    if (!actor) throw new StapleError("validation", '--person needs your name: run `staple config set humanName "Your Name"` first.');
  }
  // A computer experiment records no author: a person at the keyboard is the decision.
  if (flag?.scope === "computer" && !person) person = isInteractive();

  const report = setLabFlag({
    id,
    value: sub === "reset" ? null : sub === "on",
    home,
    workspace: () => resolveWorkspace({ db: values.db, ws: values.ws }).store,
    actor: actor ?? process.env.STAPLE_AGENT ?? process.env.USER ?? null,
    person: person ? { via: "cli" } : null,
  });
  if (values.json) return console.log(JSON.stringify(report));
  console.log(flagLine(report));
  const note = flagNote(report);
  if (note) console.log(`  ${note}`);
}

/** The workspace a listing reads, or none: with no --ws and nothing resolving here, this computer's flags alone. */
function listedWorkspace(values: { db?: string; ws?: string }) {
  try {
    return [resolveWorkspace({ db: values.db, ws: values.ws }).store];
  } catch (error) {
    if (values.db === undefined && values.ws === undefined && error instanceof StapleError && error.code === "not_found") return [];
    throw error;
  }
}

function printReport(report: LabsReport): void {
  const groups: Array<{ heading: string; flags: readonly LabFlagReport[]; none: string }> = [
    { heading: "This computer", flags: report.computer.flags, none: "no experiments on this computer in this build" },
    ...report.workspaces.map((ws) => ({
      heading: `Workspace ${ws.slug}${ws.members.shared ? ` (shared with ${ws.members.count} members)` : ""}`,
      flags: ws.flags,
      none: "no workspace experiments in this build",
    })),
  ];
  for (const group of groups) {
    console.log(group.heading);
    if (group.flags.length === 0) console.log(`  ${group.none}`);
    for (const flag of group.flags) {
      console.log(`  ${flagLine(flag)}`);
      const note = flagNote(flag);
      if (note) console.log(`    ${note}`);
    }
  }
  if (report.workspaces.length === 0) console.log("No workspace here: pass --ws to list a workspace's experiments.");
  for (const entry of report.env.ignored) console.log(`STAPLE_LABS ignores ${entry.message}`);
  if (report.noLongerExperiments.length > 0) {
    console.log("No longer experiments");
    for (const former of report.noLongerExperiments) {
      console.log(`  ${former.id}  ${former.outcome === "graduated" ? "part of Staple" : "removed"} in ${former.in}`);
    }
  }
}

/** `id  on (workspace)  Title`, one line per flag. */
function flagLine(flag: LabFlagReport): string {
  const value = flag.paused ? "paused" : flag.effective ? "on" : "off";
  return `${flag.id}  ${value} (${flag.source})  ${flag.title}`;
}

/** What the line cannot say: a lock, a pause, a restart, an unreadable value, a conflict, the last change. */
function flagNote(flag: LabFlagReport): string | null {
  const parts: string[] = [];
  if (flag.lockedBy === "env") parts.push(`set by STAPLE_LABS for this process; stored ${flag.stored === null ? "nothing" : flag.stored ? "on" : "off"}`);
  if (flag.paused) parts.push(`paused: needs ${flag.requires.join(" and ")}`);
  else if (flag.lockedBy === "requires") parts.push(`needs ${flag.requires.join(" and ")}`);
  if (flag.restartPending) parts.push(`${flag.effective ? "on" : "off"} at next start`);
  // A workspace row this build cannot read is cleared by a reset; an unreadable config.json refuses every write until it is fixed.
  if (flag.unreadable) parts.push(`reads as off: ${flag.unreadable}${flag.ws !== undefined ? `; \`staple labs reset ${flag.id} --ws ${flag.ws} --person\` clears it` : ""}`);
  if (flag.conflict) parts.push("changed on two devices while offline; resolve it in Settings → Labs or staple cloud resolve");
  if (flag.changedAt && !flag.lockedBy) parts.push(`changed by ${flag.changedBy ?? "someone"} at ${flag.changedAt}`);
  return parts.length === 0 ? null : parts.join("; ");
}
