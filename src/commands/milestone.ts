/**
 * `staple milestone` — the CLI half of design/milestones.md (STA-172, R3b).
 *
 *   milestone ls [--all]
 *   milestone show <ref>
 *   milestone new "<title>" [-d desc] [--criteria "a;b"] [--target D] [--start D] [--from-epic <ref>] [--preview]
 *   milestone set <ref> [-d desc] [--criteria "a;b"] [--target D|none] [--start D|none]
 *   milestone criterion <ref> <n> (--met | --unmet | --unknown) [--evidence E]... [-m note]
 *                       [--follow-up "<title>" [--follow-up-description D]] [--run <run-id>]
 *   milestone add <milestone> <ref> [--reference | --before R | --after R | --at N] [--base N] [-m note]
 *   milestone rm <milestone> <ref> [--reference] [--base N]
 *   milestone mv <ref> (--before R | --after R | --at N | --to <milestone>) [--base N]
 *   milestone reorder <milestone> <r1,r2,…> [--base N]
 *
 * Every subcommand answers `--json` with the ONE shape `MilestoneStore` returns
 * — the same object MCP and HTTP hand back — so a script reading `show` and a
 * script reading the result of `add` parse the same thing. Title, assignee and
 * status are edited with the ordinary issue commands; `set` takes the dates and
 * the goal (description and acceptance criteria, which are the issue's own
 * fields, edited here too because they are what a goal run works toward). Errors are thrown as `StapleError` and
 * formatted by the top-level catch in cli.ts like every other command's.
 */
import { parseArgs } from "node:util";
import { primeReviewContext } from "../core/coordination/review-tasks.js";
import { checkpointRevisions } from "../core/coordination/verify.js";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import type { MilestoneListRow, MilestoneView } from "../core/milestone-store.js";
import type { CriterionVerdict } from "../core/milestone-goal.js";
import { resolveWorkspace } from "../core/workspace.js";
import { StapleError } from "../core/types.js";
import { percentText } from "../core/plan-accounting.js";

const USAGE = "Use: ls, show, new, set, criterion, add, rm, mv, reorder, stream, checkpoint";

/** `--criteria "a;b"`, split as `staple new` splits it; absent leaves them alone, "" clears them. */
function criteriaOption(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  return raw.split(";").map((criterion) => criterion.trim()).filter(Boolean);
}

function hoursText(seconds: number | null): string {
  return seconds === null ? "—" : `${Math.round((seconds / 3600) * 10) / 10}h`;
}

/** `none` clears a date on the CLI; absent leaves it alone. */
function dateOption(raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  return raw.trim().toLowerCase() === "none" ? null : raw;
}

function integerOption(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new StapleError("validation", `${flag} must be an integer; got "${raw}".`);
  return value;
}

function progressCell(row: Pick<MilestoneView, "progress">): string {
  const percent = percentText(row.progress.percent, row.progress.complete);
  // A horizon's planned work items (planning on) are in the denominator, as in its percent, and
  // the units of its ideas delivered outside the tracker in the numerator.
  const done = row.progress.counts.done + (row.progress.delivered ?? 0);
  return `${done}/${row.progress.countable + (row.progress.planned ?? 0) + (row.progress.delivered ?? 0)} ${percent}`;
}

/** A horizon's planned, delivered-outside and unsized ideas, with planning on; nothing for a plain milestone. */
function plannedText(progress: MilestoneView["progress"]): string {
  if (progress.planned === undefined) return "";
  return ` · ${progress.planned} planned${progress.delivered ? ` · ${progress.delivered} delivered outside the tracker` : ""}${progress.unsized ? ` · ${progress.unsized} unsized` : ""}`;
}

function summaryLine(row: MilestoneListRow | MilestoneView): string {
  const m = row.milestone;
  const next = row.next ? `  next ${row.next.identifier}` : "";
  return `${m.identifier.padEnd(9)} ${m.state.padEnd(9)} ${(m.targetDate ?? "no target").padEnd(10)} ${progressCell(row).padEnd(10)} ${m.title}${next}`;
}

function printStreams(view: MilestoneView): void {
  if (!view.streams?.length && !view.inactiveStreams?.length) return console.log("no streams");
  for (const [i, row] of (view.streams ?? []).entries()) {
    const source = [row.epicIdentifier, row.workspace ?? "Not on this computer"].filter(Boolean).join(" · ");
    console.log(`  ${i + 1}. ${row.name} (${source})  ${row.members.join(", ")}`.trimEnd());
  }
  for (const row of view.inactiveStreams ?? []) {
    console.log(`  –  ${row.name} (${row.workspace ?? "Not on this computer"})  no visible tickets`);
  }
}

function printView(view: MilestoneView): void {
  const m = view.milestone;
  console.log(`${m.identifier} · ${m.title}`);
  console.log(
    `state ${m.state} · status ${m.status}${m.assignee ? ` · @${m.assignee}` : ""} · target ${m.targetDate ?? "none"} · start ${m.startDate ?? "none"} · revision ${view.revision}`,
  );
  console.log(`progress ${progressCell(view)}${plannedText(view.progress)} · ${view.progress.total} leaves${view.progress.complete ? " · complete" : ""}`);
  if (view.heldByPlan) console.log(`held by plan · ${view.heldByPlan} ${view.heldByPlan === 1 ? "idea" : "ideas"} on it not shipped yet`);
  if (view.planSteps && view.planSteps.length > 0) {
    console.log("plan steps");
    for (const step of view.planSteps) console.log(`  ${step.need.padEnd(16)} ${step.who.padEnd(6)} ${step.title}`);
  }
  if (m.description) console.log(`about    ${m.description.split("\n")[0]}`);
  printGoal(view);
  if (view.streams?.length || view.inactiveStreams?.length) {
    console.log("streams");
    printStreams(view);
  }
  if (view.references?.length) {
    console.log("references");
    for (const row of view.references) {
      const detail = row.unavailable ?? `${row.status}  ${row.title}`;
      console.log(`  ${row.identifier.padEnd(9)} ${detail}${row.note ? ` · ${row.note}` : ""}`);
    }
  }
  if (view.members.length === 0) {
    console.log("members  (none)");
    return;
  }
  console.log("members");
  for (const member of view.members) {
    const indent = member.nestedUnder ? "    " : "  ";
    const kind = member.kind === "task" ? "" : ` · ${member.kind}`;
    console.log(`${indent}${String(member.position).padStart(2)}. ${member.identifier.padEnd(9)} ${member.status.padEnd(11)} ${member.title}${kind}`);
  }
  if (view.next) console.log(`next     ${view.next.identifier} (queue position ${view.next.position})`);
}

function printGoal(view: MilestoneView): void {
  const { goal } = view;
  const pace = goal.pace;
  console.log(`pace     ${pace.verdict}: ${pace.message} (labor ${hoursText(pace.laborSeconds)}, remaining ${hoursText(pace.remainingSeconds)}${pace.partial ? ", partly planned" : ""})`);
  for (const link of view.checkpointLinks ?? []) {
    const target = link.problem ? `${link.problem} (${link.criterionId})` : `Checkpoint ${link.checkpoint}`;
    const status = link.unavailable ?? (link.done ? "Done" : `Waits on ${link.identifier}`);
    console.log(`  ${target} · Verified with ${link.identifier} · ${status}`);
  }
  if (goal.criteria.length === 0) {
    console.log("goal     (no criteria: staple milestone set <ref> --criteria \"a;b\")");
    return;
  }
  console.log(`goal     ${goal.counts.met}/${goal.counts.total} met${goal.met ? " · met" : ""}`);
  for (const criterion of goal.criteria) {
    const evidence = criterion.evidence.length === 0 ? "" : `  [${criterion.evidence.map((item) => item.kind === "ticket" ? item.ref : item.value).join(", ")}]`;
    const why = criterion.why && criterion.marked !== null ? `  (${criterion.why})` : "";
    console.log(`  ${String(criterion.position).padStart(2)}. ${criterion.verdict.padEnd(7)} ${criterion.text}${evidence}${why}`);
  }
}

export async function runMilestoneCommand(rest: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      preview: { type: "boolean" },
      reference: { type: "boolean" },
      epic: { type: "string" },
      workspace: { type: "string" },
      name: { type: "string" },
      "ack-renumber": { type: "boolean" },
      target: { type: "string" },
      start: { type: "string" },
      from: { type: "string" },
      "repository-id": { type: "string" },
      "from-epic": { type: "string" },
      description: { type: "string", short: "d" },
      criteria: { type: "string" },
      met: { type: "boolean" },
      unmet: { type: "boolean" },
      unknown: { type: "boolean" },
      evidence: { type: "string", multiple: true },
      "follow-up": { type: "string" },
      "follow-up-description": { type: "string" },
      run: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      at: { type: "string" },
      to: { type: "string" },
      base: { type: "string" },
      note: { type: "string", short: "m" },
    },
  });
  const [sub = "ls", first, second] = positionals;
  if (values["ack-renumber"]) acknowledgeRenumbers();
  if (sub !== "checkpoint" && (values.from !== undefined || values["repository-id"] !== undefined)) {
    throw new StapleError("validation", "Use --from and --repository-id with milestone checkpoint.");
  }
  if (values.reference && sub !== "add" && sub !== "rm") {
    throw new StapleError("validation", "Use --reference with milestone add or rm.");
  }
  if (sub !== "stream" && [values.epic, values.workspace, values.name].some(v => v !== undefined)) {
    throw new StapleError("validation", "Use --epic, --workspace and --name with milestone stream add.");
  }
  const actor = process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
  const need = (value: string | undefined, what: string): string => {
    if (!value) throw new StapleError("validation", `staple milestone ${sub} needs ${what}`);
    return value;
  };
  const position = {
    before: values.before,
    after: values.after,
    at: integerOption(values.at, "--at"),
  };
  const baseRevision = integerOption(values.base, "--base");
  const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
  const milestones = store.milestones();
  if (sub === "ls" || sub === "show" || sub === "criterion") await primeReviewContext(store);

  let view: MilestoneView;
  switch (sub) {
    case "ls": {
      const rows = milestones.list({ all: values.all === true });
      if (values.json) return console.log(JSON.stringify(rows));
      if (rows.length === 0) return console.log(values.all ? "no milestones" : "no open milestones");
      for (const row of rows) console.log(summaryLine(row));
      return;
    }
    case "checkpoint": {
      const action = need(first, "add, rm or relink");
      const allowed = new Set(["db", "ws", "json", "base", "ack-renumber", "from", "repository-id"]);
      const invalid = Object.keys(values).find(key => !allowed.has(key));
      if (invalid || positionals.length > 5) throw new StapleError("validation", "Use milestone checkpoint add|rm|relink <milestone> <checkpoint> <ticket>.");
      const raw = need(positionals[3], "a checkpoint number or ID");
      view = milestones.editCheckpoint(need(second, "a milestone"), {
        action, checkpoint: /^\d+$/.test(raw) ? Number(raw) : raw, ticket: need(positionals[4], "a ticket"),
        from: values.from, repositoryId: values["repository-id"], baseRevision,
      }, actor);
      break;
    }
    case "stream": {
      const action = need(first, "add, rm, ls or mv");
      const milestone = need(second, "a milestone reference");
      const options: Record<string, string[]> = {
        ls: [], add: ["epic", "workspace", "name", "base", "ack-renumber"],
        rm: ["base", "ack-renumber"], mv: ["base", "before", "after", "at", "ack-renumber"],
      };
      if (!Object.hasOwn(options, action)) throw new StapleError("validation", "Use milestone stream add, rm, ls or mv.");
      const allowed = new Set(["db", "ws", "json", ...options[action]!]);
      const invalid = Object.keys(values).find(key => !allowed.has(key));
      if (invalid) throw new StapleError("validation", `Unexpected --${invalid} for milestone stream ${action}.`);
      if (positionals.length > (action === "mv" || action === "rm" ? 4 : 3)) {
        throw new StapleError("validation", `Too many arguments for milestone stream ${action}.`);
      }
      if (action === "ls") view = milestones.get(milestone);
      else if (action === "add") {
        const { epic, workspace, name } = values;
        view = milestones.editStream(milestone, { action, epic, workspace, name, baseRevision }, actor);
      } else {
        const stream = need(positionals[3], "a stream name or key");
        view = milestones.editStream(milestone, { action, stream, baseRevision, ...(action === "mv" ? position : {}) }, actor);
      }
      if (values.json) return console.log(JSON.stringify(view));
      return printStreams(view);
    }
    case "show":
      view = milestones.get(need(first, "a milestone reference"));
      break;
    case "new": {
      const result = milestones.create(
        {
          title: first,
          description: values.description ?? null,
          acceptanceCriteria: criteriaOption(values.criteria),
          targetDate: dateOption(values.target) ?? null,
          startDate: dateOption(values.start) ?? null,
          fromEpic: values["from-epic"] ?? null,
          preview: values.preview === true,
        },
        actor,
      );
      if (values.json) return console.log(JSON.stringify(result));
      if (result.preview) {
        const m = result.milestone;
        console.log(`would create  ${m.title}  (milestone${m.targetDate ? `, target ${m.targetDate}` : ""}${m.startDate ? `, start ${m.startDate}` : ""})`);
        for (const member of result.members) console.log(`  + member  ${member.identifier}  at ${member.position}`);
        console.log(`hierarchy changes: ${result.hierarchyChanges.length === 0 ? "none" : String(result.hierarchyChanges.length)}`);
        return;
      }
      view = result;
      break;
    }
    case "set":
      view = milestones.update(
        need(first, "a milestone reference"),
        {
          targetDate: dateOption(values.target),
          startDate: dateOption(values.start),
          description: values.description === undefined ? undefined : values.description.trim() === "" ? null : values.description,
          acceptanceCriteria: criteriaOption(values.criteria),
        },
        actor,
      );
      break;
    case "criterion": {
      const verdicts = (["met", "unmet", "unknown"] as const).filter((verdict) => values[verdict] === true);
      if (verdicts.length !== 1) throw new StapleError("validation", "staple milestone criterion needs exactly one of --met, --unmet or --unknown");
      const position = integerOption(need(second, "the criterion's number (1-based)"), "the criterion number")!;
      if (values["follow-up-description"] !== undefined && values["follow-up"] === undefined) {
        throw new StapleError("validation", "--follow-up-description describes a --follow-up; give its title with --follow-up.");
      }
      const ref = need(first, "a milestone reference");
      const snapshot = verdicts[0] === "met" && store.labFlagState("coordination").effective
        ? await checkpointRevisions(store, ref, position) : undefined;
      view = milestones.markCriterion(
        ref,
        position,
        {
          ...snapshot,
          verdict: verdicts[0] as CriterionVerdict,
          evidence: values.evidence ?? [],
          note: values.note ?? null,
          followUp: values["follow-up"] === undefined ? null : { title: values["follow-up"], description: values["follow-up-description"] ?? null },
          run: values.run ?? null,
        },
        actor,
      );
      break;
    }
    case "add":
      view = milestones.addMember(
        need(first, "a milestone reference"),
        need(second, "the issue to add"),
        { ...position, baseRevision, reference: values.reference, note: values.note ?? null },
        actor,
      );
      break;
    case "rm":
      view = milestones.removeMember(need(first, "a milestone reference"), need(second, "the member to remove"), { baseRevision, reference: values.reference }, actor);
      break;
    case "mv":
      view = milestones.moveMember(need(first, "the member to move"), { ...position, to: values.to, baseRevision }, actor);
      break;
    case "reorder": {
      // Comma-separated, like `statuses reorder`: one shell word per LIST.
      const refs = need(second, "a comma-separated order").split(",").map((s) => s.trim()).filter(Boolean);
      view = milestones.reorderMembers(need(first, "a milestone reference"), refs, { baseRevision }, actor);
      break;
    }
    default:
      throw new StapleError("validation", `Unknown subcommand "${sub}". ${USAGE}`);
  }
  if (values.json) return console.log(JSON.stringify(view));
  printView(view);
}
