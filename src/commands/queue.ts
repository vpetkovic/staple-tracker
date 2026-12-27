/**
 * `staple queue` — the CLI half of design/queue.md (STA-168, R2c).
 *
 *   queue [ls] [--all] [--effective] [--actor A]
 *   queue next [--actor A] [--scope <ref|follow-ups>] [--any-assignee]
 *   queue add <ref> [--before R | --after R | --at N] [--base N] [-m note] [--override -m why]
 *   queue rm <ref> [--base N]
 *   queue mv <ref> (--before R | --after R | --at N) [--base N]
 *   queue reorder <r1,r2,…> [--base N]
 *   queue prune [--base N]
 *
 * TWO ORDERS, both shown. The default listing is PLAN order — the rows a human
 * put in the queue, containers included, with each container's expansion
 * indented under it and a `→ n` effective cue per leaf. `--effective` is the
 * order an AGENT receives, with the eligibility column and the `path` column —
 * the milestone the row is planned under, then its ancestor epics (R3d).
 * `queue next` is the one row an agent should take and everything it stepped over.
 *
 * Every mutation goes through `QueueStore.mutate`, the same method MCP and HTTP
 * call, and every subcommand answers the same `{revision, entries, effective}`
 * under `--json` — so a script reading `queue` and a script reading the result
 * of `queue add` parse one shape. Errors are thrown as `StapleError` and
 * formatted by the top-level catch in cli.ts like every other command's.
 */
import { parseArgs } from "node:util";
import type {
  EffectiveQueueRow,
  QueueEntry,
  QueueVerb,
  QueueView,
} from "../core/queue-store.js";
import { resolveWorkspace } from "../core/workspace.js";
import { stageBlock } from "../core/flow-stage-block.js";
import { StapleError } from "../core/types.js";

const USAGE = "Use: ls, next, add, rm, mv, reorder, prune (staple queue --help)";

/**
 * `staple queue --help`. The global `staple help` lists the verbs; this says
 * what the command MEANS — that there are two orders and which one you are
 * looking at, and which refusal each surface can hand back — because that is
 * what an agent gets wrong at the moment it is holding a refusal.
 */
const HELP = `staple queue — the pickup plan: an explicit, human-ordered sequence of what
agents take next, independent of status, priority and display grouping.

  queue [ls] [--all] [--effective] [--actor A]
  queue next [--actor A] [--scope <ref>] [--any-assignee]
  queue add <ref> [--before R | --after R | --at N] [--base N] [-m note] [--override -m why]
  queue rm <ref> [--base N]
  queue mv <ref> (--before R | --after R | --at N) [--base N]
  queue reorder <r1,r2,...> [--base N]
  queue prune [--base N]

TWO ORDERS, and the difference is the whole command.

  RAW PLAN ORDER      what a human queued, containers and milestones included,
                      in the order they put them. This is the default listing
                      and it is what add/mv/reorder edit. --all keeps the
                      resolved entries visible.
  EFFECTIVE ORDER     what an AGENT receives: every container expanded
                      depth-first to its open leaf work (an epic is never a
                      checkout target). Finding blockers can precede their
                      targets. An optional follow-up band comes next, then
                      unqueued leaves in presentation order. --effective prints
                      eligibility. The default listing shows a "-> n" cue per
                      leaf, and "queue next" is its first takeable row.

Every row is classified resolved | gated | blocked | claimed | unavailable | eligible, first
match wins, and none is ever dropped: rank orders work, it never lifts a
blocker, a gate, a live claim or a resolved status.

SCOPED PICKUP. "queue next --scope <ref>" answers the same question inside one
container: an epic, a milestone, or any issue with children. A row is inside
when queueing the scope would reach it: any descendant, and the members (plus
their descendants) of the scope or of any milestone under it. The container does not
have to be queued: rows the plan reaches keep their effective order, and the
scope's unqueued work follows in the order queueing the scope would give it
(a milestone's membership order, then the tree). Eligibility, reasons and each
row's position in the whole effective order are unchanged; "skipped" lists only
rows inside the scope. An unknown ref is not_found (exit 3); a leaf, or a ref
from another workspace, is validation (exit 2). A null next with nothing
unresolved in skipped means the scope has no open work left.

REFUSALS. --base N is the revision a listing printed; a stale one is refused
with revision_conflict (exit 7), the one retryable code a tracker write
returns, and the server order stands. With queue.policy = strict (staple
settings get queue.policy) a
checkout of a row the plan puts later than an eligible one is refused with
out_of_order (exit 10), naming what to take instead — it is neither conflict
(exit 4, somebody got there first) nor gated (exit 9, a human must act), and
retrying clears none of the three. A human steps over the plan on the record
with "staple checkout <ref> --override -m <why>".

FOLLOW-UPS. --scope follow-ups orders detached findings by priority, proximity
and age, even when queue.followUps is off. It never returns plan steps.
Scoped pickup also includes finding blockers of the scope and its members.

ESTIMATES. With queue.requireEstimate on (off by default), "queue add" refuses
work that has no estimate, with validation (exit 2): a task by its own
estimate, an epic, a milestone or any parent by the open tasks queueing it
would hand to agents. The refusal names every unestimated ticket (in --json,
detail.unestimated). The check runs when work is added: a replay or a move of a
queued entry, and work added later under a queued container, are not judged. A
person queues it anyway with "queue add <ref> --override -m <why>": the reason
becomes the entry's note and a queue_estimate_overridden event records who and
why. An empty reason is refused.

SHARED WORKSPACES. With a member list on this machine (staple cloud members),
"queue next" also skips a ticket assigned to ANOTHER member, as
assigned_to_other_member: it is theirs to take. Unassigned work, your own and an
agent's free-text assignee stay eligible, and strict ordering applies to what is
left. --any-assignee turns the member rule off for one answer. Without a member
list nothing changes.

--json prints {revision, entries, effective} on every subcommand, and
{revision, next, skipped} for "queue next" ({revision, scope, next, skipped}
with --scope; with planning on also planSteps, the plan steps of the horizons it
concerns) — the same shape MCP and the UI server answer. Full contract: design/queue.md.`;

function integerOption(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new StapleError("validation", `${flag} must be an integer; got "${raw}".`);
  return value;
}

/** The `→ n eligibility` cue: where a row landed for an agent, and whether it may take it. */
function cue(row: EffectiveQueueRow): string {
  const detail =
    row.eligibility === "blocked" && Array.isArray(row.detail?.blockers) && (row.detail.blockers as string[]).length > 0
      ? ` ${(row.detail.blockers as string[]).join(", ")}`
      : row.eligibility === "gated" && row.detail?.queuedBy
        ? ` ${(row.detail.queuedBy as { identifier: string }).identifier}`
        : row.eligibility === "claimed" && row.detail?.heldBy
          ? ` ${String(row.detail.heldBy)}`
          : "";
  return `→ ${String(row.position).padEnd(3)} ${row.eligibility}${detail}`;
}

function planLine(entry: QueueEntry, row: EffectiveQueueRow | undefined, expanded: number): string {
  const tail = row ? cue(row) : expanded > 0 ? `container (${expanded})` : "container";
  return ` ${String(entry.planPosition).padStart(2)}  ${entry.identifier.padEnd(9)} ${entry.status.padEnd(11)} ${entry.title.slice(0, 46).padEnd(46)} ${tail}`;
}

/**
 * Where the row is PLANNED, as one column: the milestone it belongs to, then
 * the ancestor epics, outermost first (R3d). Empty for a top-level row that no
 * milestone contains.
 */
function pathLabel(row: EffectiveQueueRow): string {
  return [...row.milestonePath, ...row.epicPath].join(" > ");
}

/** The `path` column's width, in the header and in every row. */
const PATH_WIDTH = 20;

function findingTag(row: EffectiveQueueRow): string {
  return row.ridesWith ? `  blocks ${row.ridesWith}` : row.followUp ? `  from ${row.followUp.foundIn}` : "";
}

function effectiveLine(row: EffectiveQueueRow): string {
  const band = row.unqueued ? "·" : row.planPosition !== null ? String(row.planPosition) : "↳";
  const label = pathLabel(row);
  // Elided rather than cut mid-identifier: a half-written ref reads as a real one.
  const path = label.length > PATH_WIDTH ? `${label.slice(0, PATH_WIDTH - 1)}…` : label;
  return `${String(row.position).padStart(3)}  ${band.padStart(3)}  ${row.identifier.padEnd(9)} ${row.eligibility.padEnd(9)} ${path.padEnd(PATH_WIDTH)} ${row.title.slice(0, 46).padEnd(46)}${findingTag(row)}${row.reason ? `  ${row.reason}` : ""}`;
}

function printPlan(view: QueueView): void {
  console.log(`queue revision ${view.revision}`);
  if (view.entries.length === 0 && !view.effective.some(row => row.followUp || row.ridesWith)) {
    console.log("(empty plan — every open issue is in the unqueued band)");
    return;
  }
  const own = new Map(view.effective.map((row) => [row.issueId, row]));
  for (const entry of view.entries) {
    const expansion = view.effective.filter((row) => row.via === entry.identifier);
    for (const row of view.effective.filter(r => r.ridesBeforeEntry === entry.issueId)) console.log(effectiveLine(row));
    console.log(planLine(entry, own.get(entry.issueId), expansion.length));
    for (const row of expansion) {
      console.log(`      ${row.identifier.padEnd(9)} ${row.title.slice(0, 46).padEnd(46)} ${cue(row)}`);
    }
  }
  if (view.effective.some(row => row.unqueued && (row.followUp || row.ridesWith))) printBands(view.effective.filter(row => row.unqueued));
}

function printBands(rows: EffectiveQueueRow[]): void {
  let prior;
  for (const row of rows) {
    if (row.band !== prior && row.unqueued) console.log(row.band === "follow_up" ? "— follow-ups —" : "— after the plan —");
    console.log(effectiveLine(row));
    prior = row.band;
  }
}

function printEffective(view: QueueView): void {
  console.log(`queue revision ${view.revision}`);
  console.log("pos  plan  issue     eligibility  path                 title");
  printBands(view.effective);
}

export function runQueueCommand(rest: string[]): void {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      all: { type: "boolean" },
      effective: { type: "boolean" },
      actor: { type: "string" },
      scope: { type: "string" },
      "any-assignee": { type: "boolean" },
      before: { type: "string" },
      after: { type: "string" },
      at: { type: "string" },
      base: { type: "string" },
      note: { type: "string", short: "m" },
      override: { type: "boolean" },
    },
  });
  const [sub = "ls", first] = positionals;
  // Before the workspace is resolved: `queue --help` has to answer in a
  // directory that has no workspace yet, like every other help does.
  if (values.help === true || sub === "help") return console.log(HELP);
  const actor = values.actor ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
  // Only the pickup answer is scoped; a listing or a plan write that silently
  // ignored it would read as though it had been honoured.
  if (values["any-assignee"] === true && sub !== "next") {
    throw new StapleError("validation", `--any-assignee applies to "queue next" only, not "queue ${sub}".`);
  }
  if (values.override === true && sub !== "add") {
    throw new StapleError("validation", `--override applies to "queue add" only, not "queue ${sub}".`);
  }
  if (values.scope !== undefined && sub !== "next") {
    throw new StapleError("validation", `--scope applies to "queue next" only, not "queue ${sub}".`);
  }
  const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
  const queue = store.queue();
  const input = {
    ref: first,
    order: first === undefined ? undefined : first.split(",").map((part) => part.trim()).filter(Boolean),
    before: values.before,
    after: values.after,
    at: integerOption(values.at, "--at"),
    baseRevision: integerOption(values.base, "--base"),
    note: values.note ?? null,
    // The human override of queue.requireEstimate: -m is its reason, and the entry's note.
    overrideReason: values.override === true ? (values.note ?? "") : undefined,
    all: values.all === true,
  };

  if (sub === "ls") {
    const view = queue.view({ all: input.all, actor });
    if (values.json) return console.log(JSON.stringify(view));
    return values.effective === true ? printEffective(view) : printPlan(view);
  }

  if (sub === "next") {
    const result = queue.effectiveQueue({
      actor,
      scope: values.scope,
      pickup: values["any-assignee"] === true ? null : store.members(),
    });
    if (values.json) {
      const { revision, scope, next, skipped } = result;
      // What `next` is worked under, as MCP next_task answers it (core/instructions.ts).
      const instructions = next ? store.instructions(next.issueId) : [];
      // The plan steps beside it, with planning on only (design/plan.md, "Plan steps"), as next_task answers them.
      const steps = store.queue().pickupSteps(scope, next?.issueId ?? null);
      const stage = result.nextOnFlow ? stageBlock(store, next!.issueId) : null;
      return console.log(JSON.stringify(scope ? { revision, scope, next, skipped, instructions, ...stage, ...steps } : { revision, next, skipped, instructions, ...stage, ...steps }));
    }
    if (result.scope) console.log(`scope    ${result.scope.identifier} (${result.scope.kind}) ${result.scope.title}`);
    for (const row of result.skipped) {
      // The member rung reads as the storyboard says it: "(assigned to marko)".
      if (row.eligibility === "assigned_to_other_member") {
        console.log(`skipped  ${row.identifier.padEnd(9)} (assigned to ${String(row.detail?.assignee ?? "?")})`);
        continue;
      }
      console.log(`skipped  ${row.identifier.padEnd(9)} ${row.eligibility.padEnd(9)} ${row.reason ?? ""}`);
    }
    if (!result.next) return console.log(`next     (nothing eligible${result.scope ? " in scope" : ""})`);
    return console.log(`next     ${result.next.identifier} (position ${result.next.position}) ${result.next.title}`);
  }

  const verbs: Record<string, QueueVerb> = { add: "add", rm: "rm", mv: "mv", reorder: "reorder", prune: "prune" };
  const verb = verbs[sub];
  if (!verb) throw new StapleError("validation", `Unknown subcommand "${sub}". ${USAGE}`);
  const view = queue.mutate(verb, input, actor);
  if (values.json) return console.log(JSON.stringify(view));
  printPlan(view);
}
