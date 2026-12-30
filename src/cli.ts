import "./quiet-sqlite-warning.js";
import { explainBlockers } from "./core/explain-blockers.js";
import { isVersionRequest, printVersion } from "./package/version.js";
import { relationHelp, relationQuestions } from "./core/coordination/relation-questions.js";
import { ticketPrefix } from "./core/ids.js";
import { readWorkspaceIdentity } from "./core/discovery.js";
import { withHub } from "./core/hub-read.js";
import { readRegistered } from "./core/workspace-tickets.js";
import { configuredHumanName } from "./mcp-view-actions.js";
/**
 * staple CLI — the human/CI surface. Mirrors the MCP tools.
 * Ships as the `staple` bin of the `staple-cli` npm package (`npx staple-cli`);
 * contributors run it from source with `npm run staple -- <command> [...args]`.
 */
import { listWorkspaceOverlaps, overlapFeedback, type OverlapFeedback } from "./core/coordination/overlap.js";
import type { PickupFeedback } from "./core/queue-store.js";
import { describeCrossBlocker, holdingCrossBlockers, resolveGates } from "./core/coordination/resolver.js";
import { parseArgs } from "node:util";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readStdinToEnd } from "./onboarding/prompts.js";
import { readInputFile } from "./core/input-file.js";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setImmediate as yieldToLoop, setTimeout as delay } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { findWorkspaceDb, resolveWorkspace } from "./core/workspace.js";
import { type NormalizedArgv, normalizeArgv } from "./cli-global-flags.js";
import { MILESTONE_KIND, assertNotReservedActor } from "./core/milestones.js";
import { renderInstructions } from "./core/instructions.js";
import { ATTEMPT_END_OPTIONS, ATTEMPT_OPEN_OPTIONS, attemptOptionsFrom, withAttempt } from "./commands/attempt.js";
import { attemptLine } from "./commands/attempts.js";
import { planLines } from "./commands/compare.js";
import type { AttemptOptions } from "./core/telemetry/attempts.js";
import { checksPhrase, subtreePullRequests, subtreePullRequestsField } from "./core/subtree-pull-requests.js";
import { setTicketBranch, ticketBranch } from "./core/ticket-branch.js";
import { versionWords } from "./core/ticket-flow.js";
import { blockText, changedWords, stageBlock, stageBlockText, stageLines } from "./core/flow-stage-block.js";
import { EXIT_CODES, exitCodeFor } from "./commands/exit-codes.js";
import { assertFeatureGate, featureGate } from "./core/labs-gates.js";
import { CLI_COMMAND_TRIGGERS, runCommandTrigger } from "./core/cloud/auto-triggers.js";
import { findMigrationRoot, planMigration, runMigration } from "./core/path-migration.js";
import {
  type ConfigPatch,
  SETTING_KEYS,
  readConfig,
  assertUsableHome,
  effectiveConfig,
  homeHasData,
  moveHome,
  resolveHome,
  setHomeOverride,
  stapleHome,
  updateConfig,
} from "./config/index.js";
import { coerceUpdateInput, updateKey, UPDATE_KEYS } from "./core/updates/config.js";
import {
  coerceSettingInput,
  requireSettingDefinition,
  settingDefinitionsFor,
  type SettingValueView,
} from "./core/settings-registry.js";
import { GENERIC_KIND_FALLBACK } from "./core/kind-appearance.js";
import { Hub, notifyHubResolvedSafe } from "./core/hub.js";
import { dataVersion } from "./core/db.js";
import { acknowledgeRenumbers, takeRenumberNotices } from "./core/identifier-moves.js";
import {
  DEFAULT_ISSUE_KIND,
  ISSUE_STATUSES,
  STATUS_CATEGORIES,
  type StatusCategory,
  StapleError,
  errorEnvelope,
  formatAgo,
  formatDuration,
  type Issue,
  type IssueGate,
  type GateRelease,
  type IssueStatus,
  type QueuedBy,
  type StapleEvent,
} from "./core/types.js";
import { COORDINATION_FLOW_GATE_BLOCKS, checkCoordinationFlowGates, type CoordinationFlowGateBlock } from "./core/coordination/flow-gates.js";
import { markAnyCriterion, reconcileSourceReviewTasks, primeReviewContext } from "./core/coordination/review-tasks.js";
import { readSourceChange } from "./core/coordination/source-change.js";
import { retractAction } from "./core/coordination/retract.js";
import { answerRefs } from "./core/coordination/verify.js";
import type { UpdateIssueInput, WorkspaceStore } from "./core/store.js";
import { requireMineLens, splitMine } from "./core/cloud/member-lens.js";
import { sharedLine, sharedStatus } from "./core/cloud/shared-status.js";
import { readConnection } from "./core/cloud/connection.js";
import { format } from "node:util";
import { hideDraftIdentifiers, publicOutput } from "./core/plan.js";
import { voidedCues, voidedLine } from "./core/void-words.js";
import { parentUnsettledWords, scaffoldedFromWords, sparkedIdeaWords } from "./core/plan-provenance-words.js";
import { attachHolderSession, sessionStamp } from "./core/session-identity.js";
import { criteriaMarks, criterionLine, type CriteriaCheck } from "./core/criterion-marks.js";
import type { CriterionVerdict } from "./core/milestone-goal.js";
import { flowDecides } from "./core/flow-guard.js";
import type { FlowActor } from "./core/flow-actions.js";
import type { RecordedOutcome } from "./core/flow-outcomes.js";
import { assertHandoffStatus, assertHandoffWorklog, worklogNudge } from "./core/worklog-standing.js";

/**
 * Everything the CLI prints goes through one place on its way out, so no command can show an
 * unpromoted idea's draft identifier (design/plan.md, "Idea numbers"): JSON hides it as
 * `identifier: null, draft: true`, text names the idea by its id (`publicOutput`). A numbered idea
 * (`idea-numbers.ts`) needs none of it: its identifier is its idea number.
 */
for (const method of ["log", "error", "warn", "info"] as const) {
  const print = console[method].bind(console);
  console[method] = (...args: unknown[]) => print(publicOutput(format(...args)));
}

/**
 * A reader that stops early (`staple show <ref> | head`) closes stdout while the CLI is still
 * writing. That is a normal end, not a crash: without a listener Node turns the EPIPE into an
 * unhandled 'error' and prints its stack trace. The rest of the output has nowhere to go, so it
 * is dropped and the command finishes its work as if it had printed everything — exiting at the
 * write could abandon a multi-step command halfway. Any other stdout failure is still raised.
 */
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") throw error;
});

const STATUS_GLYPHS: Record<string, string> = {
  backlog: "◌",
  todo: "○",
  in_progress: "◐",
  in_review: "◑",
  // A ring with a pause bar: parked, not progressing. Deliberately not another
  // partial fill — the fill sequence means "how far along", and a gate is not a
  // stop on that path any more than `blocked` is.
  awaiting_approval: "⊙",
  done: "●",
  blocked: "⊘",
  cancelled: "✕",
};

/**
 * A glyph for a status this file has never heard of (STA-140), chosen by the
 * status's CATEGORY — so `awaiting_approval` renders as the gate it is instead
 * of as `?`. The built-in map above still wins for the seeded seven, which keeps
 * every existing line byte-identical.
 */
const CATEGORY_GLYPHS: Record<StatusCategory, string> = {
  unstarted: "◌",
  ready: "○",
  active: "◐",
  review: "◑",
  gated: "⏸",
  blocked: "⊘",
  done: "●",
  cancelled: "✕",
};

/**
 * Status id -> category for the workspace this process opened.
 *
 * Module-level and populated by `getStore` because `line()` is shared by nine
 * commands and threading a store through all of them to render one character
 * would be a worse trade than one process-scoped map. A CLI process opens
 * exactly one workspace, so there is nothing here to get stale.
 */
const statusCategories = new Map<string, StatusCategory>();

/**
 * Kind id -> its resolved TERMINAL FALLBACK (R5e, STA-185).
 *
 * The same process-scoped device as `statusCategories` above and populated in
 * the same place, for the same reason: the row renderers are shared and a
 * terminal has no business being handed a store to look up one character.
 *
 * The value is the `fallback` field of the kind's resolved appearance — the ONE
 * field of that record a terminal can draw. `source`/`value` name a Lucide icon,
 * an emoji or an SVG document, none of which a pipe can render, and the emoji in
 * particular is double-width in most terminals and would break the column the
 * characterisation suite pins. `fallback` is validated as 1 to 4 code points of
 * printable text, so it is exactly as safe as the status glyph beside it.
 */
const kindFallbacks = new Map<string, string>();
let glyphStore: WorkspaceStore | null = null;
let statusCategoriesLoaded = false;
let kindFallbacksLoaded = false;
let lastResolvedDbPath: string | undefined;

function ensureStatusCategories(): void {
  if (statusCategoriesLoaded || glyphStore === null) return;
  statusCategoriesLoaded = true;
  statusCategories.clear();
  for (const status of glyphStore.getStatuses()) statusCategories.set(status.id, status.category);
}

function ensureKindFallbacks(): void {
  if (kindFallbacksLoaded || glyphStore === null) return;
  kindFallbacksLoaded = true;
  kindFallbacks.clear();
  for (const kind of glyphStore.getKindsWithAppearance()) kindFallbacks.set(kind.id, kind.appearance.fallback);
}

const PRIORITY_MARKS: Record<string, string> = {
  critical: "!!",
  high: "!",
  medium: " ",
  low: "·",
};

function statusGlyph(status: string): string {
  const builtin = STATUS_GLYPHS[status];
  if (builtin !== undefined) return builtin;
  ensureStatusCategories();
  const category = statusCategories.get(status);
  return (category ? CATEGORY_GLYPHS[category] : undefined) ?? "?";
}

function glyph(issue: Pick<Issue, "status" | "priority">): string {
  return `${statusGlyph(issue.status)}${PRIORITY_MARKS[issue.priority] ?? " "}`;
}

/**
 * The kind, as a suffix, and ONLY when it is not the default (STA-124).
 *
 * Two decisions in one line. It is a SUFFIX rather than a column because
 * `line()` is shared by nine commands and its three columns are load-bearing —
 * `characterize-cli-human-output` pins them by byte offset — so a new column
 * would reshuffle every row in the tracker to say `task` on most of them.
 *
 * And it is SUPPRESSED for the default because `task` is the unremarkable case.
 * A row that says `· epic` or `· bug` is carrying information; a column that
 * reads `task` nine times out of ten is carrying noise, and it would push the
 * title — the thing you are actually scanning for — further right on every
 * line. The criterion this serves is "an epic is distinguishable in the
 * terminal", and distinguishability is a property of the exception, not of the
 * rule. `staple show` prints the kind unconditionally; that is the surface for
 * completeness.
 */
function kindSuffix(kind: string): string {
  return kind === DEFAULT_ISSUE_KIND ? "" : ` · ${kind}`;
}

/**
 * The kind's terminal glyph. A kind this process has not been told about — an
 * older server, or a vocabulary changed after the store was opened — gets the
 * same generic mark the resolver would have given it, never a blank, because a
 * missing leading character would shift that one row's columns.
 */
function kindGlyph(kind: string): string {
  ensureKindFallbacks();
  return kindFallbacks.get(kind) ?? GENERIC_KIND_FALLBACK;
}

/**
 * `line()` LED BY THE KIND GLYPH — the list surfaces (`ls`, `tree`, and the
 * children under `show`), R5e (STA-185).
 *
 * Deliberately NOT folded into `line()` itself. `line()` is shared by twelve
 * commands and `characterize-cli-human-output` pins each of them by byte offset;
 * a leading column there would re-flow `new`, `done`, `checkout`, `release`,
 * `block`, `inbox`, `board` and `wait` for the sake of a criterion that names
 * three commands. So the glyph is a wrapper the three list surfaces opt into,
 * and every other row renders exactly as it always did.
 *
 * It LEADS rather than sits between the status glyph and the identifier because
 * the kind is the coarsest fact on the row: `staple ls | grep '^◆'` is the epic
 * filter, and it only works at the start of the line. `kindSuffix` still spells
 * the non-default kind out in words at the far end — the glyph is for scanning,
 * the word is for grepping, and neither reads as the other.
 */
function kindLine(issue: Issue, extra = ""): string {
  return `${kindGlyph(issue.kind)} ${line(issue, extra)}`;
}

function line(issue: Issue, extra = ""): string {
  const assignee = issue.assignee ? ` @${issue.assignee}` : "";
  // The status column stays 11 wide. `awaiting_approval` is 17 and overflows it,
  // nudging that one row's title right — accepted deliberately over widening the
  // column, which would re-flow every line of every list for the sake of the
  // rarest status in the system. A configured status can be longer still, and
  // the same answer applies: one row moves, not every row.
  return `${glyph(issue)} ${issue.identifier.padEnd(9)} ${issue.status.padEnd(11)} ${issue.title}${assignee}${kindSuffix(issue.kind)}${extra}`;
}

function printGateReleases(entries: readonly GateRelease[]): void {
  for (const state of ["unstarted", "claimed", "started", "completed"] as const) {
    const rows = entries.filter(entry => entry.state === state);
    if (rows.length === 0) continue;
    console.log(`Approved · ${state}${state === "unstarted" ? " (can recall)" : ""}:`);
    for (const row of rows) {
      console.log(`  ${row.identifier}  ${row.title}${row.inherited ? " (inherited)" : ""}${row.claimedBy ? " · held by " + row.claimedBy : ""}`);
    }
  }
}

/**
 * The one gate cue every list row uses, so `ls`, `inbox`, `tree` and the child
 * list under `show` can never describe the same ticket two different ways.
 *
 * Two mutually exclusive facts, and the row says at most one of them: this row
 * HOLDS a queue ("awaiting VP"), or it stands in one ("queued: STA-108/VP").
 * Empty for everything else, so an unrelated row renders exactly as it always
 * did.
 */
function gateCue(gate: IssueGate | null, queuedBy: QueuedBy | null): string {
  if (queuedBy) return `  [queued: ${queuedBy.identifier}/${queuedBy.owner}]`;
  if (gate?.state === "pending") return `  [awaiting ${gate.owner}]`;
  return "";
}

/**
 * `shared with marko · syncing automatically`, in a shared workspace, for the text of `ls`
 * and `inbox`; null otherwise, so a solo workspace prints exactly what it always did. Reads
 * the member list and the connection record on this machine, never the network.
 */
function sharedLineOf(store: WorkspaceStore): string | null {
  const lens = store.members();
  if (lens === null) return null;
  let auto = false;
  try {
    auto = readConnection(stapleHome(), lens.cache.repositoryId)?.auto === true;
  } catch {
    // An unreadable record: say what is shared, not that it syncs.
  }
  return sharedLine(sharedStatus(lens.cache), auto);
}

function getStore(values: { db?: string; ws?: string; "ack-renumber"?: boolean }) {
  // A number this command uses may have moved, and the caller says it knows (`WorkspaceStore.requireTarget`).
  if (values["ack-renumber"] === true) acknowledgeRenumbers();
  const opened = resolveWorkspace({ db: values.db, ws: values.ws });
  // Defer vocabulary reads until text rendering actually requests a glyph, so `--json`
  // and write commands pay zero extra SQLite queries on startup.
  glyphStore = opened.store;
  statusCategoriesLoaded = false;
  kindFallbacksLoaded = false;
  lastResolvedDbPath = opened.dbPath;
  return opened;
}


const SLEEP_LOCK = new Int32Array(new SharedArrayBuffer(4));

/** Blocking sleep for synchronous retries and `wait`. */
function sleep(ms: number): void {
  if (ms > 0) Atomics.wait(SLEEP_LOCK, 0, 0, ms);
}

/** SQLITE_BUSY and friends: contention, not corruption — safe to try again. */
function isTransientLock(error: unknown): boolean {
  return (
    (error as { code?: string } | null)?.code === "ERR_SQLITE_ERROR" &&
    /locked|busy/i.test((error as Error).message)
  );
}

/** Run a poll tick; a lock contention costs the tick, never the process. */
function tolerateLock<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (isTransientLock(error)) return undefined;
    throw error;
  }
}

/**
 * Bounded retry for the reads a poller must land before it can start blocking.
 * Long-lived pollers open the workspace while other agents are mid-commit, and
 * openDb runs `PRAGMA journal_mode=WAL` before busy_timeout is armed
 * (core/db.ts), so a concurrent writer can fail the open outright. One-shot
 * commands let that surface; `wait` and `events --follow` promise to block, so
 * they retry briefly instead of dying at t=0.
 */
function readWithRetry<T>(read: () => T, intervalMs: number): T {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return read();
    } catch (error) {
      if (attempt >= 20 || !isTransientLock(error)) throw error;
      sleep(Math.min(intervalMs, 100));
    }
  }
}

/** Numeric flag parse that fails loudly instead of looping on a silent NaN. */
function positiveOption(raw: string | undefined, fallback: number, flag: string): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new StapleError("validation", `--${flag} must be a positive number, got "${raw}"`);
  }
  return value;
}

/**
 * Idleness durations for --steal-if-stale / --if-stale. Accepts `90s`, `30m`,
 * `2h`, `3d`, or a bare number of seconds. Returns seconds.
 *
 * A bad duration is a hard validation error, never a silent 0: `--steal-if-stale
 * xyz` collapsing to "steal anything" is precisely the automatic behaviour this
 * feature exists to avoid.
 */
function parseDuration(raw: string, flag: string): number {
  const match = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(raw.trim());
  if (!match) {
    throw new StapleError(
      "validation",
      `--${flag} must be a duration like 90s, 30m, 2h, 3d, or a number of seconds, got "${raw}"`,
    );
  }
  const scale = { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[match[2]!]!;
  return Number(match[1]) * scale;
}

/**
 * `--estimate <dur>` / `--no-estimate`, folded into the store's three-state
 * patch value: undefined (untouched), null (cleared), or a number of seconds.
 *
 * ## Why clearing is a separate BOOLEAN flag, not `--estimate ""`
 *
 * `--estimate "$EST"` with `EST` unset expands to `--estimate ""`, and an empty
 * string that means "erase the estimate" would make an unset shell variable
 * silently destroy data. A distinct flag cannot be produced by accident: nothing
 * expands to `--no-estimate`. So an empty value is a validation error (via
 * parseDuration, which already refuses one), and erasing is something you have
 * to say out loud.
 *
 * Passing both is refused rather than resolved by precedence — whichever order
 * we picked, half the users who typed both would get the opposite of what they
 * meant, and there is no reading of "set it to 2h and also clear it" worth
 * guessing at.
 */
function estimateOption(
  raw: string | undefined,
  clear: boolean | undefined,
): number | null | undefined {
  if (clear && raw !== undefined) {
    throw new StapleError("validation", "--estimate and --no-estimate cannot be used together");
  }
  if (clear) return null;
  if (raw === undefined) return undefined;
  return parseDuration(raw, "estimate");
}

/**
 * The blocker set `staple blocked-by` replaces the issue's with. The set is replaced whole, so
 * an absent or blank list used to clear every blocker without a word; only --none clears.
 */
function blockedByVerbList(raw: string | undefined, extra: readonly string[], none: boolean | undefined): string[] {
  if (extra.length > 0) {
    throw new StapleError(
      "validation",
      `usage: staple blocked-by <ref> <R1,R2> | staple blocked-by <ref> --none (unexpected argument "${extra[0]}"; separate blockers with commas)`,
    );
  }
  if (none && raw !== undefined) throw new StapleError("validation", "a blocker list and --none cannot be used together");
  if (none) return [];
  const refs = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (refs.length === 0) {
    throw new StapleError(
      "validation",
      "staple blocked-by needs a blocker list or --none: staple blocked-by <ref> <R1,R2> | staple blocked-by <ref> --none.",
    );
  }
  return refs;
}

/**
 * The edit `staple criteria` asks for, or null when it names none (it then prints the list).
 * `--set "a;b"` replaces the list and `--clear` empties it; `--rm 2,3` (positions as the list
 * stands; repeatable) and `--add "c"` (repeatable, `;` splits) edit it in place. A replace with nothing in it
 * is refused rather than read as a clear, as `blocked-by` refuses an empty list.
 */
function criteriaVerbEdit(values: { set?: string; add?: string[]; rm?: string[]; clear?: boolean }): Pick<
  UpdateIssueInput,
  "acceptanceCriteria" | "addCriteria" | "removeCriteria"
> | null {
  const replacing = values.set !== undefined || values.clear === true;
  const editing = values.add !== undefined || values.rm !== undefined;
  if (!replacing && !editing) return null;
  if (values.set !== undefined && values.clear) throw new StapleError("validation", "--set and --clear cannot be used together.");
  if (replacing && editing) throw new StapleError("validation", "--set/--clear replace the list whole; edit it with --rm and --add instead, not both.");
  if (values.clear) return { acceptanceCriteria: [] };
  const split = (raw: string) => raw.split(";").map((s) => s.trim()).filter(Boolean);
  if (values.set !== undefined) {
    const criteria = split(values.set);
    if (criteria.length === 0) throw new StapleError("validation", 'staple criteria --set needs at least one criterion ("a;b"); --clear removes them all.');
    return { acceptanceCriteria: criteria };
  }
  const add = (values.add ?? []).flatMap(split);
  if (values.add !== undefined && add.length === 0) throw new StapleError("validation", "staple criteria --add needs a criterion.");
  const removeCriteria = values.rm === undefined ? undefined : values.rm.join(",").split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    if (!/^\d+$/.test(s)) throw new StapleError("validation", `staple criteria --rm takes positions such as 2,3; got "${s}".`);
    return Number(s);
  });
  if (removeCriteria !== undefined && removeCriteria.length === 0) throw new StapleError("validation", "staple criteria --rm needs a position.");
  return { ...(add.length > 0 ? { addCriteria: add } : {}), ...(removeCriteria === undefined ? {} : { removeCriteria }) };
}

const CRITERIA_USAGE =
  'staple criteria <ref> [--set "a;b" | --clear | --rm 2,3 --add "c" | --mark N met|unmet|unknown [--evidence E]... [-m note]]';

/** Marked criteria as `staple criteria` and `staple show` print them, and any mark that counts for nothing. */
function marksLines(marks: CriteriaCheck): string[] {
  return [
    ...marks.criteria.map((criterion) => criterionLine(criterion) + (criterion.note ? `  - ${criterion.note}` : "")),
    ...(marks.cleared ?? []).map((mark) => `  cleared: ${mark.markedBy}'s ${mark.verdict} mark on "${mark.criterion}" (${mark.reason === "removed" ? "the criterion was removed" : "a later mark replaced it"})`),
  ];
}

/** Criteria numbered as `staple criteria --rm` names them. */
function criteriaLines(criteria: readonly string[]): string[] {
  return criteria.map((criterion, index) => `  ${index + 1}. ${criterion}`);
}

/**
 * `staple estimate <ref> <dur>` / `staple estimate <ref> --clear`, resolved to the store's
 * REQUIRED value: seconds to set, or null to clear. Never undefined — that is the
 * status verb's "leave it alone", and this verb exists only to change the estimate.
 *
 * The grammar keeps `estimateOption`'s shell-safety property (see above) in both of the
 * shapes an unset variable can take:
 *
 *  - `staple estimate STA-42 "$EST"` with EST unset passes `""`, which `parseDuration`
 *    refuses — an empty string is never a clear.
 *  - `staple estimate STA-42 $EST` unquoted passes nothing at all, which is refused here
 *    as a missing duration — an absent value is never a clear either.
 *
 * Only the literal `--clear` erases, and `<dur> --clear` together is refused rather than
 * resolved by precedence, for the reason `estimateOption` gives.
 */
function estimateVerbValue(
  ref: string | undefined,
  raw: string | undefined,
  extra: readonly string[],
  clear: boolean | undefined,
): number | null {
  const usage = "usage: staple estimate <ref> <dur> | staple estimate <ref> --clear";
  if (ref === undefined || ref.trim() === "") throw new StapleError("validation", `${usage} (no issue given)`);
  if (extra.length > 0) {
    throw new StapleError("validation", `${usage} (unexpected argument "${extra[0]}")`);
  }
  if (clear && raw !== undefined) {
    throw new StapleError("validation", "a duration and --clear cannot be used together");
  }
  if (clear) return null;
  if (raw === undefined) {
    throw new StapleError(
      "validation",
      `${usage} (no duration given; an estimate is only cleared by --clear)`,
    );
  }
  try {
    return parseDuration(raw, "estimate");
  } catch (error) {
    // The duration is a positional here, not the --estimate flag the shared sentence names.
    if (error instanceof StapleError) throw new StapleError("validation", error.message.replace(/^--estimate/, "<dur>"));
    throw error;
  }
}

/** Read from argv, not parsed values: a parse failure must still honour --json. */
const jsonMode = process.argv.includes("--json");

/**
 * The run whose own instructions a read adds: `--run <id>` when given; otherwise, inside a
 * session `staple run drive` started, its run, but only for the ticket that session was handed
 * (`STAPLE_RUN_TICKET`), so a session reading some other ticket sees that ticket as it is.
 */
function instructionRunId(store: WorkspaceStore, ref: string, run: string | undefined): string | null {
  if (run !== undefined) return store.runs().get(run).id;
  const envRun = process.env.STAPLE_RUN?.trim();
  const envTicket = process.env.STAPLE_RUN_TICKET?.trim();
  if (!envRun || !envTicket) return null;
  try {
    const issue = store.getIssue(ref);
    if (issue.identifier !== envTicket && issue.id !== envTicket) return null;
    return store.runs().get(envRun).id;
  } catch {
    return null;
  }
}

/** Every line of `text` led by `prefix`; blank lines stay blank. */
/**
 * `new`'s `--blocks` takes an optional scope: bare, it blocks the found-in ticket. parseArgs has
 * no optional values, so a bare one is spelled `--blocks=` before parsing, which reads back as "".
 * Only a word shaped like a ticket (an identifier or an id) is taken as the scope, so a title
 * after a bare `--blocks` stays the title; nothing after `--` is rewritten.
 */
function findingBlocksArgs(args: readonly string[]): string[] {
  const end = args.indexOf("--");
  const scopeLike = /^(?:[A-Za-z][A-Za-z0-9]*-\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  return args.map((arg, index) => {
    if (arg !== "--blocks" || (end >= 0 && index > end)) return arg;
    const next = args[index + 1];
    return next !== undefined && scopeLike.test(next) ? arg : "--blocks=";
  });
}

function indentBlock(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((row) => (row === "" ? row : `${prefix}${row}`))
    .join("\n");
}

function outJson(payload: unknown): void {
  /**
   * An identifier this command used was renumbered on this device: the answer says so
   * (`identifier-moves.ts`, `RenumberNotice`) — in the document an agent parses, not only
   * on stderr where it would not look.
   */
  const notices = takeRenumberNotices();
  if (notices.length > 0 && payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
    console.log(JSON.stringify({ ...(payload as Record<string, unknown>), renumbered: notices }, hideDraftIdentifiers));
    return;
  }
  for (const notice of notices) console.error(`note: ${notice.message}`);
  console.log(JSON.stringify(payload, hideDraftIdentifiers));
}

/** Every renumber notice a command left and did not put in its JSON answer, said now. */
function sayRenumberNotices(toStderr: boolean): void {
  for (const notice of takeRenumberNotices()) {
    if (toStderr) console.error(`note: ${notice.message}`);
    else console.log(`note: ${notice.message}`);
  }
}

function agentName(explicit?: string): string {
  return explicit ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
}

/** `staple doc --revert N | --retract | --restore`: as the agent, or as the person with `--person`. */
function takeBackDocument(
  store: WorkspaceStore,
  ref: string,
  key: string,
  values: { revert?: string; retract?: boolean; restore?: boolean; reason?: string; base?: string; person?: boolean; json?: boolean },
): void {
  const number = (raw: string, flag: string): number => {
    if (!/^[1-9]\d*$/.test(raw)) throw new StapleError("validation", `${flag} takes a revision number, got "${raw}".`);
    return Number(raw);
  };
  // Asked before the name: with the experiment off, setting a name first would be for nothing.
  store.assertLabFlag("retraction");
  const name = values.person ? configuredHumanName() : null;
  if (values.person && name === null) {
    throw new StapleError("validation", '--person records this as yours, so it needs your name: run `staple config set humanName "Your Name"` first.');
  }
  const actor = name ?? agentName();
  const options = {
    reason: values.reason,
    baseRevision: values.base === undefined ? undefined : number(values.base, "--base"),
    ...(name === null ? {} : { person: { via: "cli" } }),
  };
  const [result, text] = (() => {
    if (values.revert !== undefined) {
      const reverted = store.revertDocument(ref, key, number(values.revert, "--revert"), options, actor);
      return [reverted, `${reverted.key} @ revision ${reverted.revision}: reverted to revision ${reverted.revertedTo}${reverted.instructions ? " (instructions)" : ""}`] as const;
    }
    if (values.retract) {
      const retracted = store.retractDocument(ref, key, options, actor);
      return [retracted, `${retracted.key} retracted @ revision ${retracted.revision}. The person can restore it if it still fits this record: staple doc ${ref} ${retracted.key} --restore --person`] as const;
    }
    const restored = store.restoreDocument(ref, key, options, actor);
    return [restored, `${restored.key} @ revision ${restored.revision}: restored from revision ${restored.restoredFrom}${restored.instructions ? " (instructions)" : ""}`] as const;
  })();
  const nudge = worklogNudge(store, ref, actor);
  if (values.json) return outJson({ ...result, ...nudge });
  console.log(text);
  printWorklogNudge(nudge);
}

/**
 * The issue reference a verb was given, or a validation refusal that names it. An absent
 * or blank positional used to reach the store as `undefined` and crash in its lookup.
 */
function requireRef(ref: string | undefined, verb: string): string {
  if (ref === undefined || ref.trim() === "") throw new StapleError("validation", `staple ${verb} needs an issue reference.`);
  return ref;
}

/**
 * Stable UI credential, kept next to the hub (0600, like Jupyter's token file). A
 * browser page cannot read the filesystem, so persistence does not weaken the
 * localhost-CSRF story — it only makes bookmarks survive server restarts. Delete the
 * file to rotate.
 */
function persistentUiToken(): string {
  // src/config/home.ts is the one resolver; this used to compute its own home
  // from `process.env.HOME ?? "~"` and could mint the token into a literal `~`
  // directory while the hub it sits beside lived somewhere else entirely.
  const home = stapleHome();
  const path = join(home, "ui-token");
  try {
    const existing = readFileSync(path, "utf8").trim();
    if (existing) return existing;
  } catch {
    // fall through to mint one
  }
  const token = randomBytes(32).toString("base64url");
  mkdirSync(home, { recursive: true });
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  return token;
}

async function completeWithHub(
  store: WorkspaceStore,
  ref: string,
  status: IssueStatus,
  comment?: string,
  estimatedSeconds?: number | null,
  by: FlowActor = { actor: agentName() },
  attempt?: AttemptOptions,
  behindReason?: string,
  paths?: string[],
) {
  if (store.categoryOf(status) === "done" && !flowDecides(store, { ref, status }, by)) await primeReviewContext(store, ref);
  const updated = await writeStatus(store, ref, { status, comment, paths, behindReason, ...(estimatedSeconds === undefined ? {} : { estimatedSeconds }) }, by, attempt);
  notifyHubResolvedSafe(store.slug, updated.identifier);
  return updated;
}

/** A status write, through the ticket's flow when it is on one: the outcome it then was is beside the issue. */
async function writeStatus(store: WorkspaceStore, ref: string, patch: UpdateIssueInput, by: FlowActor, attempt?: AttemptOptions): Promise<Issue & { flowOutcome?: RecordedOutcome }> {
  const { throughFlow } = await import("./core/flow-guard.js");
  const { cliRecorder } = await import("./commands/flow-outcome.js");
  const { written, outcome } = await throughFlow(store, { ref, status: patch.status, note: patch.comment, behindReason: patch.behindReason }, { ...cliRecorder(store, by.actor), person: by.person },
    (flow) => store.updateIssue(ref, { ...patch, ...flow.patch }, by.actor, attempt, flow.internal));
  return outcome ? { ...written, flowOutcome: outcome } : written;
}

/** Who a status write is from: a person deciding with `--person`, under their own name. */
async function deciding({ agent, person }: { agent?: string; person?: boolean }): Promise<FlowActor> {
  if (!person) return { actor: agentName(agent) };
  const { writer } = await import("./commands/plan.js");
  const { actor, options } = writer(true);
  return { actor, person: options.person };
}

/** `approve` and `request-changes` on a ticket that waits on a person at its stage. False where a parent's gate has the say. */
async function printStageDecision(store: WorkspaceStore, ref: string, decision: "approve" | "request_changes", { json, message }: { json?: boolean; message?: string }, by: FlowActor): Promise<boolean> {
  const { decideAtStage } = await import("./core/flow-outcomes.js");
  const { cliRecorder } = await import("./commands/flow-outcome.js");
  const decided = await decideAtStage(store, ref, decision, message, { ...cliRecorder(store, by.actor), person: by.person });
  if (!decided) return false;
  if (store.isResolvedStatus(decided.issue.status)) notifyHubResolvedSafe(store.slug, decided.issue.identifier);
  const issue = { ...decided.issue, flowOutcome: decided.outcome };
  if (json) outJson(issue);
  else await printMoved(issue);
  return true;
}

/** The issue a status write left, and the outcome it was on the ticket's flow. */
async function printMoved(issue: Issue & { flowOutcome?: RecordedOutcome }): Promise<void> {
  console.log(line(issue));
  if (!issue.flowOutcome) return;
  const { outcomeLines } = await import("./commands/flow-outcome.js");
  console.log(`  ${outcomeLines(issue.flowOutcome)[0]}`);
}

function pathList(values: string[] | undefined): string[] | undefined {
  return values?.flatMap(value => value.split(",")).map(path => path.trim()).filter(Boolean);
}

function printPickup(feedback: PickupFeedback): void {
  for (const line of feedback.coordination?.guidanceLines ?? []) console.log(line);
  if (feedback.predictionSkipped) console.log("Overlap prediction skipped. No declared paths, branch or worklog files.");
}

function printOverlapFeedback(feedback: Partial<OverlapFeedback>): void {
  for (const { other, files } of feedback.overlapWarnings ?? []) {
    console.log("Overlap with " + other.identifier + " in " + other.workspace + " · " + files.join(", "));
  }
  if (feedback.releaseRequested) console.log(feedback.releaseRequested.message);
}

// Checkpoint and attempt already emit the store's complete JSON response. For
// their text-only summaries add the advisory after the command has succeeded.
function progressAdvisory(rest: string[], attempt = false): void {
  if (jsonMode || asksForHelp(rest)) return;
  try {
    // Also accept flags before the reference, including --ws and --db.
    const positionals: string[] = [];
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index]!;
      if (arg === "--") { positionals.push(...rest.slice(index + 1)); break; }
      if (!arg.startsWith("-")) positionals.push(arg);
      else if (!arg.includes("=") && arg !== "--ack-renumber") index++;
    }
    if (attempt && positionals[0] !== "heartbeat") return;
    const ref = positionals[attempt ? 1 : 0];
    if (!ref) return;
    const { store } = getStore(workspaceFlags(rest));
    printOverlapFeedback(overlapFeedback(store, ref));
  } catch { /* Reporting must never turn a completed write into a failure. */ }
}

/** A holder's worklog reminder, for a progress write that printed prose: on stderr, beside the answer. */
function printWorklogNudge(nudge: ReturnType<typeof worklogNudge>): void {
  if (nudge.worklog) console.error(`worklog ${nudge.worklog.state}: ${nudge.worklog.action}`);
}

/** listEvents' own row cap — drain in pages so an event burst is never truncated. */
const EVENT_PAGE = 200;

/** Head of the log: where a follower starts when no --since is given. */
function latestSeq(store: WorkspaceStore): number {
  const row = store.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number };
  return row.s;
}

/** Single formatter, so one-shot and --follow output can never drift apart. */
function formatEvent(event: StapleEvent): string {
  return `${String(event.seq).padStart(4)}  ${event.createdAt.slice(0, 19)}  ${event.kind.padEnd(18)}  ${JSON.stringify(event.payload)}`;
}

function warnExecFailure(event: StapleEvent, reason: string, json: boolean): void {
  const message = `--exec hook failed for event ${event.seq} (${event.kind}): ${reason}`;
  if (json) {
    console.error(JSON.stringify({ code: "exec_failed", message, detail: { seq: event.seq, kind: event.kind }, retryable: false }));
  } else {
    console.error(message);
  }
}

/**
 * Hook dispatch: `sh -c '<cmd> "$@"' staple-exec <json>` keeps full shell power
 * while handing the event over as one already-quoted argv element — splicing JSON
 * into a shell line would break on its own quotes and spaces. The same JSON is in
 * STAPLE_EVENT for hooks that prefer the environment. A failing hook is reported
 * and skipped: a broken listener must never take the stream down with it.
 * Under --json the hook's stdout is redirected to stderr so NDJSON stays clean.
 */
async function dispatchEvent(command: string, event: StapleEvent, json: boolean): Promise<NodeJS.Signals | undefined> {
  const payload = JSON.stringify(event);
  const posix = process.platform !== "win32";
  const signals: NodeJS.Signals[] = posix ? ["SIGINT", "SIGTERM", "SIGHUP"] : [];
  let child: ChildProcess | undefined;
  let interrupted: NodeJS.Signals | undefined;
  // A signal to the follower alone must also stop the shell's descendants.
  // Only target a group we started, while its leader is still our child.
  function stopHook() {
    if (!posix || !child?.pid || child.pid <= 1 || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  function interrupt(signal: NodeJS.Signals) {
    interrupted ??= signal;
    stopHook();
  }
  for (const signal of signals) process.on(signal, interrupt);
  process.once("exit", stopHook); // The reader can close stdout during a hook.
  try {
    child = spawn("/bin/sh", ["-c", `${command} "$@"`, "staple-exec", payload], {
      detached: posix,
      env: { ...process.env, STAPLE_EVENT: payload },
      stdio: ["ignore", json ? 2 : "inherit", "inherit"],
    });
    const [status, signal] = await once(child, "close");
    // A finishing hook can queue both its exit and a signal to the follower.
    await yieldToLoop();
    if (!interrupted && status !== 0) {
      warnExecFailure(event, signal ? `killed by ${signal}` : `exited ${status}`, json);
    }
  } catch (error) {
    warnExecFailure(event, error instanceof Error ? error.message : String(error), json);
  } finally {
    process.off("exit", stopHook);
    for (const signal of signals) process.off(signal, interrupt);
  }
  return interrupted;
}

// ------------------------------------------------------------------ config

/** Left column width for `config show`, so a script can slice the key off a line. */
const CONFIG_KEY_WIDTH = 14;

function configLine(key: string, value: string, note: string): string {
  return `${key.padEnd(CONFIG_KEY_WIDTH)}${value}  (${note})`;
}

/**
 * Coerce a command-line string into the typed value its key expects — through
 * the registry's global definitions (R6a), so a new machine preference is
 * settable the moment it is registered without a new arm here.
 */
function configValueFor(key: string, raw: string | undefined): ConfigPatch {
  if (raw === undefined) {
    throw new StapleError("validation", `config set ${key} needs a value`);
  }
  const field = updateKey(key);
  if (field) return { updates: coerceUpdateInput(field, raw) };
  const definition = settingDefinitionsFor("global").find((d) => d.configKey === key);
  if (!definition) {
    throw new StapleError(
      "validation",
      `Unknown config key "${key}". Settable keys: ${[...SETTING_KEYS, ...UPDATE_KEYS.map(k => "updates." + k)].join(", ")}.`,
    );
  }
  return { [key]: coerceSettingInput(definition, raw, "config set") } as ConfigPatch;
}

/**
 * `staple config` — plan §2 and the command table rows for `config` and
 * `config home`. Show effective settings and where each one came from, set UI
 * preferences, and relocate the machine home as a verified migration.
 */
async function runConfigCommand(rest: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      // Scoped to this command on purpose: the plan gives `--home` to the
      // configuration and diagnostic commands, not to the task surface.
      home: { type: "string" },
      move: { type: "boolean" },
      yes: { type: "boolean" },
    },
  });
  if (values.home !== undefined) setHomeOverride(values.home);
  const sub = positionals[0] ?? "show";

  if (sub === "show") {
    const effective = effectiveConfig();
    if (values.json) {
      outJson(effective);
      return;
    }
    console.log(configLine("home", effective.home.value, effective.home.source));
    console.log(
      configLine("config", effective.configPath, effective.configPresent ? "present" : "absent"),
    );
    console.log(
      configLine(
        "locator",
        effective.locator.path,
        effective.locator.present ? "present" : "absent",
      ),
    );
    console.log(
      configLine("browser", effective.settings.browser.value, effective.settings.browser.source),
    );
    console.log(
      configLine("port", String(effective.settings.port.value), effective.settings.port.source),
    );
    console.log(
      configLine(
        "setup",
        effective.settings.setupComplete.value ? "complete" : "incomplete",
        effective.settings.setupComplete.source,
      ),
    );
    console.log(
      configLine("human", effective.settings.humanName.value || "(unset: the gate's owner)", effective.settings.humanName.source),
    );
    console.log(
      configLine("notify", effective.settings.attentionNotifications.value ? "on" : "off", effective.settings.attentionNotifications.source),
    );
    console.log(
      configLine("startup", effective.settings.startupWorkspace.value, effective.settings.startupWorkspace.source),
    );
    console.log(configLine("navigation", effective.settings.navigation.value || "(the default order)", effective.settings.navigation.source));
    console.log(configLine("open", effective.settings.openScope.value, effective.settings.openScope.source));
    console.log(configLine("tailnet", effective.settings.tailnetUrl.value || "(unset: links stay local)", effective.settings.tailnetUrl.source));
    console.log(configLine("destination", effective.settings.openDestination.value, effective.settings.openDestination.source));
    // Kept off stdout so the settings table stays clean to parse.
    if (effective.unknownKeys.length > 0) {
      console.error(
        `note: ${effective.configPath} carries ${effective.unknownKeys.join(", ")} — written by a newer staple, preserved unread.`,
      );
    }
    return;
  }

  if (sub === "get") {
    const key = positionals[1] ?? "";
    const field = key === "updates.checkAnsweredAt" ? "checkAnsweredAt"
      : key === "updates.checkConsentedAt" ? "checkConsentedAt" : updateKey(key);
    if (!field && !SETTING_KEYS.some(k => k === key)) throw new StapleError("validation", `Unknown config key "${key}".`);
    const loaded = readConfig(stapleHome());
    const value = field ? loaded.config.updates[field] : Reflect.get(loaded.config, key);
    const explicit = field ? Object.hasOwn(loaded.updatesRaw, field) : loaded.explicitKeys.includes(key);
    const source = explicit ? "config" : "default";
    if (values.json) outJson({ key, value, source });
    else console.log(`${key} = ${typeof value === "string" ? value : JSON.stringify(value)}  (${source})`);
    return;
  }

  if (sub === "set") {
    const key = positionals[1];
    if (key === undefined) {
      throw new StapleError("validation", "usage: staple config set <key> <value>");
    }
    const patch = configValueFor(key, positionals[2]);
    const home = stapleHome();
    const withdraw = patch.updates?.followHub === false && readConfig(home).config.updates.followHub;
    const updated = updateConfig(home, patch);
    if (withdraw) {
      const { withdrawFleetReport } = await import("./core/cloud/fleet.js");
      await withdrawFleetReport({ home });
    }
    const field = updateKey(key);
    const value = field ? updated.updates[field] : Reflect.get(updated, key);
    if (values.json) {
      outJson({ key, value, path: join(home, "config.json") });
      return;
    }
    console.log(`${key} = ${typeof value === "string" ? value : JSON.stringify(value)}  (${join(home, "config.json")})`);
    return;
  }

  if (sub === "home") {
    const target = positionals[1];
    if (target === undefined) {
      throw new StapleError("validation", "usage: staple config home <path> --move --yes");
    }
    // Shape first, so a relative path or a filesystem root always reports the
    // real problem rather than "you forgot --move".
    const desired = assertUsableHome(target, "config home <path>");
    const current = resolveHome();

    if (!values.move && desired !== current.path && homeHasData(current.path)) {
      throw new StapleError(
        "validation",
        `${current.path} already holds data. Moving the home is a migration — re-run with --move (and --yes) to copy it, or it would be stranded.`,
      );
    }
    if (!values.yes) {
      throw new StapleError(
        "validation",
        `Refusing to change the machine home without --yes. Would move ${current.path} to ${desired}.`,
      );
    }

    const result = moveHome({ from: current.path, to: desired });

    // The locator is only consulted when STAPLE_HOME is unset, so a move made
    // inside a shell that exports it writes a pointer nothing will read.
    if (process.env.STAPLE_HOME) {
      console.error(
        `warning: STAPLE_HOME is set to ${process.env.STAPLE_HOME} and outranks the bootstrap locator. Unset STAPLE_HOME for the new home to take effect.`,
      );
    }
    // Hub path repair belongs to a later ticket; say so rather than let the user
    // find out when a workspace resolves to the retained copy.
    if (result.staleHubPaths > 0) {
      console.error(
        `warning: ${result.staleHubPaths} hub registration(s) still point inside ${result.from}. Re-run \`staple init\` in those workspaces to repoint them.`,
      );
    }

    if (values.json) {
      outJson(result);
      return;
    }
    if (result.noop) {
      console.log(`Home is already ${result.to}; recorded it in the bootstrap locator.`);
    } else {
      console.log(
        `Moved the staple home to ${result.to} (${result.copied.length} entr${result.copied.length === 1 ? "y" : "ies"} copied).`,
      );
      console.log(`Bootstrap locator updated: ${result.locator}`);
      console.log(
        `The old home is retained at ${result.retained} — delete it once the new one checks out.`,
      );
    }
    return;
  }

  throw new StapleError(
    "validation",
    `Unknown config subcommand "${sub}". Try: staple config [show|get <key>|set <key> <value>|home <path> --move --yes]`,
  );
}

/**
 * `staple migrate` — move this repository's state from `.tasks/tasks.db` to
 * `.staple/staple.db`, or resume a migration a crash interrupted.
 *
 * Preview by default, mutate only with `--yes`. The plan's TTY matrix applies
 * that shape to every mutating command ("Without `--yes`, exit 2 without
 * mutation"), and it matters more here than anywhere else: this is the one
 * command that moves a database, and the plan's risk register is about exactly
 * this operation going wrong.
 *
 * The plan folds migration into `init` and bare `staple`. Both of those depend
 * on A6's consent and TTY machinery, which does not exist yet — and plan §1
 * step 4 requires printing "the exact migration command", which has to be a real
 * command for the sentence to be satisfiable. So the engine lives in
 * `core/path-migration.ts` with no CLI knowledge, this command is a thin shell
 * over it, and A6 composes the same two functions into `init`.
 */
function runMigrateCommand(options: { dir?: string; yes: boolean; json: boolean }): void {
  const start = resolve(options.dir ?? process.cwd());
  const root = findMigrationRoot(start);
  if (!root) {
    throw new StapleError(
      "not_found",
      `No staple workspace at or above ${start}. Run \`staple init\` to create one.`,
    );
  }

  const plan = planMigration(root);

  if (plan.action === "blocked") {
    throw plan.blocker ?? new StapleError("conflict", plan.reason);
  }

  if (plan.action === "already_current") {
    if (options.json) {
      console.log(JSON.stringify({ action: plan.action, root, reason: plan.reason, changed: false }));
    } else {
      console.log(plan.reason);
    }
    return;
  }

  if (!options.yes) {
    const preview = {
      action: plan.action,
      root,
      from: plan.sourcePath,
      to: plan.targetPath,
      workspace: plan.identity,
      reason: plan.reason,
      changed: false,
      confirmWith: "staple migrate --yes",
    };
    if (options.json) {
      console.error(JSON.stringify(preview));
    } else {
      console.log(plan.action === "resume" ? "Resume an interrupted migration:" : "Path migration plan:");
      console.log(`  from    ${plan.sourcePath}`);
      console.log(`  to      ${plan.targetPath}`);
      if (plan.identity) {
        console.log(`  workspace  ${plan.identity.slug} (prefix ${plan.identity.prefix})`);
      }
      console.log("");
      console.log("The legacy database is retained as a rollback copy; nothing is deleted.");
      console.log("Re-run with --yes to apply.");
    }
    process.exitCode = EXIT_CODES.validation;
    return;
  }

  const result = runMigration(root);

  if (options.json) {
    console.log(JSON.stringify({ ...result, root, changed: true }));
    return;
  }
  console.log(
    `${result.resumed ? "Resumed and completed" : "Migrated"} workspace "${result.slug}" ` +
      `(prefix ${result.prefix}) to ${result.targetPath}.`,
  );
  const tables = Object.entries(result.rowCounts).filter(([, n]) => n > 0);
  if (tables.length > 0) {
    console.log(`Verified: ${tables.map(([table, n]) => `${table} ${n}`).join(", ")}.`);
  }
  if (result.backupPath) {
    console.log(`Legacy database retained at ${result.backupPath} — delete it once you are satisfied.`);
  }
  console.log(`Journal kept at ${result.journalPath}.`);
  for (const warning of result.warnings) console.log(`warning: ${warning}`);
}

const HELP = `staple — local-first task tracker for coding agents

Workspace
  (no command) [--yes]                  set this repo up if it needs it, then open the UI
              as staple open does (on this workspace, with every other one a
              click away); a new workspace is only made inside a Git checkout:
              in any other folder nothing is written and the UI opens on All
              workspaces, passing this folder on as the one to add (staple init
              makes one there anyway); --yes skips the questions and takes the
              defaults — the same choices staple init --yes makes (a legacy
              .tasks repo is migrated; the legacy database is retained);
              with no terminal, --yes still does the setup but refuses to start
              the server and prints the follow-up commands, exit 0 (outside a
              Git checkout it exits 2 and writes nothing); without --yes it
              exits 2 and names the explicit commands instead of prompting
  init [--slug s] [--global <slug>] [--yes] [--no-gitignore] [--json]
              create + register a workspace and EXIT — never starts the UI;
              repo-local also writes .staple/AGENTS.md, the working protocol for
              agents on this repo — an existing one is never overwritten — and
              .staple/.gitignore, which ignores the database but NOT AGENTS.md;
              a new workspace is set up for planning (horizons Now and Next take
              its first two numbers);
              a legacy .tasks repo is opened where it is unless --yes migrates it;
              refuses to create one in /, your home folder, the staple home
              or inside a .staple/.tasks folder (one already listed there opens)
  guide [--export <new-file>] [--json]  compare this repository's AGENTS.md with
              the installed template. Export a separate copy to merge by hand.
              Existing files are always preserved.
  migrate [--dir p] [--yes]             move a legacy .tasks/tasks.db workspace to
              .staple/staple.db, or resume one a crash interrupted; previews and
              exits 2 without --yes; the legacy database is retained, never deleted
  install [status] [--from p] [--yes] [--update-path] [--check-updates] [--rollback]
              install/switch a user-owned staple runtime under <home>/runtime;
              previews and exits 2 without --yes; PATH edits need --update-path
  update status                         local version, consent, releases and blockers (offline)
  update check [--channel stable|nightly]  check once without enabling daily checks
  update [--to v] [--channel stable|nightly] [--when-idle] [--no-restart] [--no-skills]
              [--replace-modified] [--progress-file path] [--trigger settings|rail|cli|policy] [--yes]
              preview and exit 2, or install with --yes
  update history [--limit N]            recent updates, newest first
  update rollback [--no-restart] [--yes]  preview or restore the previous runtime
  update prune [--yes]                  preview or prune older versions
  update skip <version|clear>           skip a release or undo a skip
  update snooze [--for 1d|clear]        pause or resume notifications
  update cancel                         cancel before the runtime switch
  update fleet status [--refresh]       cached computers, or contact the service
  update fleet policy set [--mode off|notify|auto] [--channel stable|nightly]
              [--target latest|version] [--window HH:MM-HH:MM|none] [--priority deviceId|none] [--trigger-all]
  skill status                          the Staple agent skill in Claude Code, Codex and
              ~/.agents, and in registered repositories (read-only there): managed,
              modified, adoptable, foreign or conflict
  skill install [--harness claude|codex|agents|all] [--yes]
              add the bundled skill to the harnesses named (all by default); previews
              and exits 2 without --yes; a linked, unknown or duplicate skill already
              there is left alone, exit 4
  skill update [--replace-modified] [--yes]
              update every skill Staple installed or released; previews and exits 2
              without --yes; a skill you edited is kept unless --replace-modified,
              which backs it up to SKILL.md.bak-<time> first; restart agent sessions
              afterwards
  add <path> [--slug s] [--migrate] --yes
              register ONE named project (never scans); previews every change
              and exits 2 without --yes; an already-registered path just refreshes;
              a new workspace is set up for planning
  discover <root> [--depth 6] [--all-found|--select a,b] [--yes]
              find workspaces beneath ONE explicit root — both layouts, bounded
              depth, no symlinks, no other filesystems; previews by default and
              registers ONLY hub rows, only for what you select; never registers
              an ambiguous directory and never initializes anything
  hub [ls|links|events]                 registry, cross-links, cross-workspace events
  hub unregister <slug|prefix> [--with-links]
              drop ONE registry row and release its prefix; the workspace database
              and every file beside it are left untouched, so staple init there
              registers it again; refuses while cross-workspace links name it
              unless --with-links removes those too
  hub prune [--yes] [--with-links]      drop every row whose recorded path is gone;
              previews and writes nothing without --yes; a dead row named by
              cross-links is kept and reported unless --with-links
  hub unlink <blocker> <blocked>        remove ONE cross-workspace link; the removal is
              recorded, so the next registry publish removes it from the registry
              too and an adopt here does not bring it back
  hub registry [status|id]              this machine's hub on a sync service: is it
              connected, and is publishing on. Local files only; no request.
  hub registry identity <hubId>         take on the registry identity another machine
              published under — the step that makes a lost machine recoverable
  hub registry connect --endpoint U --token S
              connect the HUB itself as a repository; publishing stays OFF
  hub registry publish [--enable|--disable]
              grant or withdraw the consent to publish this machine's workspace
              LIST; with neither flag, publish it now. Only ever adds: names are sent
              once, and nothing another machine published is removed, so any number
              of machines can publish one registry. Granting prints exactly what is
              uploaded. No other consent implies this one.
  hub registry adopt [--apply]          adopt the registry the service holds: its
              workspaces, its links, and the links other machines removed; previews
              and writes nothing to this hub without --apply
  hub registry backup <enable|disable|create|ls|rm>
              point-in-time copies of the registry — a further decision
  hub registry restore <backupId> [--apply]
              rewind the registry ON THE SERVICE to a backup, then adopt what comes
              back; reports one decision per incoming workspace
  doctor [--json] [--dir p] [--home p]  read-only diagnosis of home, config, hub, workspace,
              schema, migration journals, experiments, UI port, runtime and assets;
              exits 1 when a check fails and prints the exact repair commands
  doctor --fix --only <check> --yes     apply ONE named idempotent repair; bare --fix is
              refused with or without --yes, and --only without --yes previews;
              a failed migration additionally needs --keep legacy|new
  config [show]                         effective machine settings and where each came from
  config get <key>                      effective value and source for one key
  config set <key> <value>              browser | port | setupComplete | humanName (your name:
              Approve and Request changes clicked in a Staple view are recorded
              under it; empty falls back to the gate's owner) |
              attentionNotifications (true: an open web page notifies when the
              Inbox gains a row; off by default) | startupWorkspace (last | all |
              workspace:<slug>; which workspace a fresh hub page opens on; last
              by default) | navigation (the order of the web UI's pages, one / between
              the two groups: tree,plan,milestones,graph/autopilot,queue,flows;
              empty for the default) | openScope (all | workspace; what staple open serves
              when no flag says: all workspaces, or only the current one as
              --single does; all by default) | tailnetUrl (the web UI address
              other devices reach, for Open in Staple on an agent's card; no
              token, query or fragment; empty by default) | openDestination
              (ask | local | tailnet; which address that card opens without
              asking once tailnetUrl is set; ask by default) |
              updates.{check,channel,mode,idleWindow,followHub,retainVersions,registry,requireSignatures}
  config home <path> --move --yes       relocate ~/.staple, verify, then repoint the
              bootstrap locator; the old home is retained until you delete it
              --home <path> targets a home other than the resolved one
  settings [ls]                         this WORKSPACE's registered settings, each with
              its value and where it came from (default | workspace)
  settings get <key>                    one setting, e.g. queue.policy
  settings set <key> <value> [--person] write one; queue.policy takes advisory | strict.
              --person records it as your decision (needs humanName); a
              person-only setting (labs.<id>) is refused without it
  labs [ls] [--ws W]                    the experiments on this computer and in this
              workspace: on or off, where that came from, who changed it, and
              STAPLE_LABS entries this staple ignores (staple labs --help)
  labs on|off|reset <id> [--ws W] --person
              turn an experiment on or off, or back to its default, in its own
              store (a workspace's synced settings, or this computer's
              config.json); a person's decision only, agents read experiments
  flow [list|show|versions|diff|moves] ...    the process agents follow on a ticket: every flow,
              one of them, or the one a ticket follows (staple flow --help)
  flow gates <ref>    what a ticket on a flow still needs to leave its stage
  flow record <ref> <outcome> [-m TEXT] [--person [--allow-round]]
              what came of the stage it is in, held to its gates; at a stage that
              waits on a person, their decision
  flow allow-round <ref> [-m TEXT] --person
              one more round for a ticket at its flow's cap
  flow duplicate|draft|discard|propose <flow> ...
              write a draft, or propose a version for a person to publish
  flow publish|restore|adopt|dismiss|scope|remove <flow> ... --person
  flow move <ref> --to-version V [--stage S] [--flow F] --person
              what agents follow is a person's to decide

Local workspace backups (offline, person only)
  backup export <file> [--force]        save a private copy including local attachments
  backup restore <file> [--into <dir>] [--yes]
              preview and exit 2. Add --yes to restore, or --into for a new workspace

Cloud (optional, off until you turn it on — see staple cloud --help)
  cloud [status] [--refresh]            this machine's relationship to a sync service.
              Local and silent: it reads files and makes NO request. --refresh is
              the only form that contacts the endpoint
  cloud connect --endpoint <url> --token <secret> [--yes]
              show the service, the repository id and where the credential will be
              stored, then connect once you agree. Nothing is sent before you do,
              and a successful connection leaves automatic sync OFF
  cloud sync                            push what this device journaled, then apply what the
              others did. The only thing that moves data in manual mode; a first run on a
              fresh clone hydrates the database, and an interrupted run resumes
  cloud disconnect [--yes]              remove this device's credential and stop all later
              cloud traffic; local data and pending operations are preserved, the
              remote state is untouched and other devices are unaffected
  cloud auto on|off                     THIS device's consent to sync without being asked
  cloud devices [ls|revoke <id>]        devices registered to this repository; revoking is
              server-side and effective on that device's next request
  cloud join ['<link>'] [--yes]         join a shared workspace from a member's invite link (no
              clone needed): preview first, then a short code a member approves. No
              secret travels over chat; once joined, the workspace syncs automatically
  cloud requests                        pending join requests
  cloud approve <code> (--as <name> | --to <member>)
              admit a new person (owner only) or add a device to a member
  cloud deny <code>                     refuse a pending join request
  cloud members [ls|rename <m> <name>|remove <m> --confirm <name>]
              who is in the workspace; removing is owner only and revokes their devices
  cloud move --to <url> [--hub] [--yes]  switch to a copy of the sync service without rejoining
  cloud share-endpoint [--yes]          publish the service address in .staple/repository.json
  cloud backup enable|disable           THIS device's consent to keep point-in-time copies
              on the service. A THIRD consent: neither connecting nor automatic sync
              turns it on. Disabling stops new backups and deletes none
  cloud backup create|ls|rm <id>        take, list and delete backups. Disaster recovery,
              not convergence: none of these moves a cursor or changes what syncs
  cloud restore <backupId> --confirm <repositoryId>
              put the repository back to that backup. Takes a pre-restore backup first,
              re-materialises the contents into a NEW epoch and moves every device onto
              it. DISCARDS anything synchronized since. Never merges database files
  cloud conflicts [--all]               fields two devices set to different things. Both
              values are kept and NEITHER is applied; the rest of the repository keeps
              synchronizing around it. Local read, no request
  cloud resolve <id> --take local|remote | --value <text> [--person]
              settle one explicitly. Emits a new operation carrying the choice so the
              other devices agree; never rewrites what disagreed, never picks for you.
              An experiment's (labs.<id>) conflict needs --person
  cloud purge --confirm <repositoryId>  DESTROY the remote state. Separately named because
              it is not disconnecting; discloses what is stored before it will accept
              the confirmation, and never touches your local database

Tasks
  create|new <title> [--paths p1,p2] [-d text] [-p prio] [--parent REF] [--assignee A]
              [--blocked-by R1,R2] [--status S] [--criteria "a;b"]
              [--found-in REF [--blocks [SCOPE]]]  file a review finding: record the
              ticket it was found in; --blocks makes it a blocker of that ticket, or of
              SCOPE (its parent chain or milestone, by identifier) in the same write
              [--kind K]                epic|task|bug|chore|spike (default task),
              or whatever "staple kinds ls" shows for this workspace
              [--estimate <dur>]        record the plan-time estimate AT PLAN TIME
  ls [--status s1,s2] [--kind k1,k2] [--assignee A] [-q text] [--all] [--mine] [--voided]
              --mine: in a shared workspace, leave out work assigned to another
              member (yours, unassigned and agents' stay) and say how much it hid;
              --voided: the voided records instead, with who voided each, when and
              why. Nothing else lists one, --all included; tree, board and inbox
              take it too
  show <ref> [--comments-before N] [--records-before N]
              context with the newest 20 comments and flow records, or an earlier page of either
              [--retracted]             and what was retracted on it: who, when and why
  explain <ref>                         trace open blocker chains to their status and owner
  tree [ref] [--voided]                 subtask tree
  compare <ref> [<ref> ...]             total labor, estimate coverage and critical path
              of each named issue, side by side, with no tree dump: every planned
              unit once (own estimate over descendants), unplanned units named,
              the planned and remaining in-subtree blockedBy paths; staple compare --help
  timing quality [--kind K] [--parent REF] [--since T] [--include S] [--exclude S]
              one quality state per timing record (exact, timing-floor, approximate,
              reconstructed, missing) and coverage over the eligible population (done
              leaves); --exclude drops states from the analysis, never from the counts;
              staple timing --help
  calibrate [--kind K] [--priority P] [--parent REF] [--since T] [--include reconstructed]
            [--for REF [--model M]]
              calibration cohorts over trusted samples (done, own estimate, exact
              work): kind, priority, work type, area and model, sparse cohorts
              falling back to broader classes, with coverage and a snapshot id;
              quantiles, 90% bounds (or what they reach), heavy tails, timing
              floors and warnings; --for forecasts an issue's duration;
              reconstructed history only on request, as its own cohorts;
              staple calibrate --help
  forecast <ref> [--reserve P] [--account A] [--model M]
              completion: remaining labor and the longest chain of remaining
              work over the plan's units, from calibrated durations less work
              done, with resampled bands; budget, apart: per provider limit on
              this machine, pace, exhaustion, the work's burn and the
              probability it leaves less than the reserve at the reset;
              staple forecast --help
  board [--voided]                      terminal kanban
  inbox [--assignee A] [--hub] [--mine] [--voided]
              ready vs queued vs blocked (pickup order);
              QUEUED is work a HUMAN has to release (see Approval gates below) and
              checkout of it is refused; BLOCKED is work waiting on other WORK;
              --hub = all workspaces; --mine as for ls
  attention [--hub]                     the work waiting on a PERSON: tickets at a
              person's stage, gates, resubmitted gates, proposed flow versions,
              blockers a person owns, reviews, failing checks, open tickets
              with merged PRs, tickets made ready by closed cross-workspace blockers,
              stopped runs, live runs whose driver stopped, silent claims, sync
              conflicts, urgent or stale findings and runs with parked follow-ups
              attention dismiss <ref|run-id|key>    see staple attention --help
  catchup [<ref>] [--all] [--behind N]  read-only catch-up briefing for stale or drifted
              work: PR state (merged/closed/failing), local git drift and overlapping
              files against the default branch, silent claims, worklog standing, and
              open dependents (blocks); staple catchup --help

Flow
  start|checkout <ref> [--agent A] [--steal-if-stale <dur>] [--override -m <why>]
              atomic checkout -> in_progress; --steal-if-stale ALSO takes over an
              issue held by another agent that has been silent at least <dur>;
              --override takes a row out of turn under queue.policy = strict, or
              steps over a cross-repository blocker (staple link), and records
              who did it and why (the reason is mandatory). It never bypasses a
              local blocker, a gate or a live claim. A predicted overlap under
              queue.overlapPolicy = hold also exits 10 (detail.code overlap_hold)
              and needs a person to authorize --override -m <why>
  done <ref> [--agent A|--person] [-m comment] [--behind-reason <why>]
              complete and notify dependents. When behind a source, explain why
              with --behind-reason or use the -m comment as the reason
  update <ref> [--paths p1,p2] [--status <status>] [--behind-reason <why>]
  cancel <ref> [--agent A|--person] [-m comment]
  status <ref> <status> [--agent A|--person] [--estimate <dur>|--no-estimate]
              any status, guards enforced; --estimate/--no-estimate re-record
              the estimate in the same write as the move
  estimate <ref> <dur> | estimate <ref> --clear   [--agent A]
              change ONLY the estimate: no status to restate, no claim needed.
              A value it already has is a no-op ("changed": false). Only --clear
              erases; an empty or missing <dur> is refused (exit 2)
  branch <ref> [<name> [--base <commit>] | --clear] [--discover]
              the branch the ticket is worked on and every pull request linked to
              it; record the branch at checkout. --discover looks for the branch's
              pull requests through the local gh and links them (read-only at
              GitHub; never changes status). See staple branch --help
  checkpoint <ref> [--done T] [--next T] [--files T] [--branch NAME]
              the handoff in one call: replace the worklog with Done, Next and
              Files touched (an omitted section is written empty) and, with
              --branch, record the branch too. The holder's moves out of
              active work (but cancel) and release are refused until it is
              current. See staple checkpoint --help
  flow review <ref> --verdict pass|changes --reviewer <id> --findings N [-m TEXT]
              record a review of the ticket's work; anyone may, not only its
              holder. Prints the review's id, which its findings name
  flow evidence <ref> --command TEXT --exit N --summary TEXT
              record a check that was run and what it returned
  flow finding <ref> --review <id> --n K --disposition D [--ticket REF] [-m TEXT]
              record how finding K of that review was answered. D: fix-here,
              blocker, follow-up, independent or note-only; the middle three may
              name the ticket it was filed as. Answered again, it is another
              record. All three are stamped with what the environment says of
              the agent session writing them, hashed: a guard against accidental
              self-review, not proof. staple show lists them
  release <ref> [--agent A] [--if-stale <dur>]
              give a claim back -> todo; --if-stale frees a claim whose holder
              has been silent at least <dur> (any caller)
              --agent names who acts, as on checkout; else $STAPLE_AGENT, else $USER

Execution attempts (one agent's tenure on one issue; opened and ended by the verbs above)
  checkout|status|done ... [--harness ID] [--harness-session ID]
              [--model M] [--account A [--provider P]] [--attempt-key K]   self-reported, all optional
  release|status|done ... --outcome failed --reason R   only the agent can say it failed
  attempt pause|resume|milestone|heartbeat|interrupt <ref> [--reason R] [-m label] [--role R | --attempt ID]
  attempt open|end <ref> --role orchestrator   coordinate an issue without claiming it
  attempt reconstruct                   rebuild attempts from events recorded before them
  attempts <ref> [--limit N] [--cursor C]
              every attempt on the issue as it reads now, oldest first, bounded
              (default 50, max 500) with truncation and coverage stated
  attempt <attempt-id>                  one attempt: transitions, chain, budget burn
  --ack-renumber  on any write: a number sync renumbered on this device is refused
              while the issue that left it is checked out, leased here, or moved
              under a day ago — this writes to whatever holds it now. Or use the id
  block <ref> --owner O --action TEXT   mark blocked with an unblock descriptor; both
              are required and non-blank (exit 2 otherwise), and a re-run replaces both
  block <ref> --hold --owner O --action TEXT   prevent pickup until explicitly resolved
  block <ref> --resolve -m TEXT          lift a pickup hold and record the decision
  blocked-by <ref> R1,R2 | --none       replace the dependency set; only --none clears
              it, and a missing or empty list is refused (exit 2)
  criteria <ref> [--set "a;b" | --clear | --rm 2,3 --add "c"] [--agent A]
              edit the acceptance criteria instead of recreating the ticket: --set
              replaces them, --rm removes by position (as listed now), then --add
              appends (repeatable; ";" splits). No flag lists them numbered. A
              criterion's mark follows its words; one removed is cleared, and the
              output says so
  criteria <ref> --mark N met|unmet|unknown [--evidence E]... [-m note] [--agent A]
              judge criterion N, as listed. met needs evidence: a ticket (it counts
              while done), <ref>:<document key>, attachment:<id>, an https URL or
              text; repeat --evidence for more. show and get_task then carry what
              each mark is still worth. On a milestone it is milestone criterion
  move <ref> --parent REF | --none [--agent A]
              move a ticket and everything under it to another parent, or to the
              top level; a loop, the depth cap, an idea and the tree of a pending
              gate are refused. Both parents re-derive their status; a child made
              to block its parent until done now blocks the new one
  void <ref> [--reason R --person [--expect FINGERPRINT]]
              take a ticket, epic or idea that should never have existed, and
              everything under it, out of what agents read (a mistake; cancel is
              for work decided against). Without --person: what it would take and
              what refuses it, nothing written, exit 2. Refused while anything in
              it is claimed, started, done, gated, on a branch or linked to an
              external issue or pull request. Labs experiment "retraction"
  void restore <ref> --person
              bring it back as it was, with everything voided with it, saying what
              could not come back
  retract --actor A --since T [--until T] [--except REF,REF]
              [--confirm FINGERPRINT --reason R --person]
              take back everything one actor wrote from T on, all of it or none:
              records are voided, scaffolds undone, comments retracted, documents
              put back to what they said before. T is an ISO instant with a zone or
              a duration back from now (2h, 3d). Without --confirm: what it would
              take, each with its inverse, what is in the way and what it cannot
              reverse, nothing written, exit 2. --except leaves those records and
              what is above them standing. Each thing comes back on its own.
              Labs experiment "retraction"
  wait <ref> [--timeout S] [--interval MS]
              block until <ref> is ready (no unresolved blockers) or finished;
              --interval default 500ms, no --timeout means wait forever
  verify <ref...> --source <producer> --evidence <url|ticket|attachment:id|note> [--note <text>]
                     [--expected <revision>] [--json]  repeat --evidence for additional items
  verify <ref...> --source <producer> --not-affected -m <reason> [--expected <revision>]
  verify <ref...> --source <producer> --follow-up [--title <text>] [--expected <revision>]
  verdict withdraw <ref> --source <producer> --verdict <id> --person [<name>] [--reason <text>]
              Only a person can withdraw a verdict. Omit the name to use your configured humanName.
  source change <source> [--from <rev>] [--to <rev>] [--for <consumer>] [--all]
  source reconcile                      queue reviews for confirmed changes and retire stale ones
  source set <ref> --name <name> --kind paths|tags|outcome|manual
              For paths, pass --repo <remote> and repeat --path <pattern>.
              For tags, pass --repo <remote> --pattern <pattern> [--next-release <tag>].
              Updates preserve the existing agreement or revocation.
              Both accept --branch <name>. Tags also accept --path and --prereleases.
  source show <ref>                     show the agreement, revision and who uses it
  source bump <ref> -m <why>            record a manual revision with a note
  contract agree <ref>                  agree the declared source, or supply source set options
  contract revoke <ref> -m <reason>     hold new work again and notify claimants
  link <blocker> <blocked>              cross-workspace dependency (identifiers, via hub)
  relate [set] <consumer> <producer> --type contract|may-affect [--watches <paths>]
  relate scope <consumer> <producer> --watches <paths> | --clear-watches
              repeat --watches or separate paths with commas
  link --questions                      choose a relation by what the work needs
  link <ticket> <milestone> --type verified-with --checkpoint <position-or-id>
  link <producer> <consumer> --type blocks|contract|may-affect
                                        sync a dependency in the consumer workspace
                                        [--check | --remove | --replace <old-type>]
  comment <ref> <text> [--author A]
  comment retract <comment-id> --reason R [--person]
              hide a mistaken comment from what agents read, keeping it in the history:
              your own, on a ticket you hold; any comment with --person
  comment restore <comment-id> --person  bring a retracted comment back

Approval gates
  gate check <ref> [--blocks sources-current,verified-current,checkpoints-met]
  gate <ref> --recall R1,R2              withdraw approval for selected unstarted tickets
  gate <ref> --owner O [-m text]        park a PARENT behind a human review: it goes
              awaiting_approval, its claim is cleared, and every open descendant is
              QUEUED — listed apart in inbox and refused at checkout (exit 9 / gated).
              Resolved work is never queued, and neither is a parent with nothing
              open under it. Refused on a leaf (use in_review) and while a gate is
              already pending; re-gating after request-changes is how you resubmit.
              A milestone with members is gateable: the gate holds its close for
              review and queues nothing through membership
  approve <ref> [--children R1,R2] [-m text]
              with no --children: resolve the gate, release the whole subtree and
              re-derive the parent from its children. With --children: release only
              those (and everything under them) and leave the parent parked.
              A ticket that waits on a person at a stage of its flow takes --person:
              your decision there, as staple flow record pass
  request-changes <ref> -m text         SEND IT BACK. Posts your note as a comment on
              <ref>, returns it to todo for the next agent, and keeps the queued
              children parked until you approve. Nobody is re-checked-out and the
              queue holds until an approve or a fresh gate cycle. The note is required.
              With --person, at a person's stage, it is staple flow record send_back

Milestones
  milestone ls [--all]                  dated, human-ordered plans (issues of the reserved
              "milestone" kind — run "staple kinds add milestone" once to enable);
              --all includes done and cancelled ones
  milestone show <ref>                  dates, derived state, progress, ordered members,
              the goal check (each criterion met/unmet/unknown with its evidence)
              and the pace against the target date
  milestone new <title> [-d desc] [--criteria "a;b"] [--target D] [--start D]
              [--from-epic <ref>] [--preview]
              --criteria are the milestone's goal (its acceptance criteria);
              --from-epic adds the epic as the ONE member (its children come along
              by descent, nothing is re-parented); --preview prints the exact plan
              and writes nothing; D is a UTC calendar day, YYYY-MM-DD
  milestone set <ref> [-d desc] [--criteria "a;b"] [--target D|none] [--start D|none]
              the dates and the goal (-d "" and --criteria "" clear); title,
              assignee and status are edited with the ordinary commands
  milestone criterion <ref> <n> (--met|--unmet|--unknown) [--evidence E]... [-m note]
              [--follow-up "<title>" [--follow-up-description D]] [--run <id>]
              judge criterion n: E is a ticket (ABC-12, counts while done), a
              document (ABC-12:plan) or text; --met needs evidence. --follow-up
              (unmet only) files a ticket through your live goal run, capped
              With coordination on, ticket evidence can be in any workspace.
  milestone checkpoint add|rm <milestone> <n|id> <ticket> [--base N]
  milestone checkpoint relink <milestone> <n> <ticket> --from <old-id>
              Verified with links follow a checkpoint when it moves. After a
              reword, choose its replacement. Use milestone show --json for
              saved IDs. Offline, use the issue ID and optional --repository-id.
  milestone add <milestone> <ref> [--reference|--before R|--after R|--at N] [--base N] [-m note]
  milestone rm <milestone> <ref> [--reference] [--base N]
              With coordination enabled, another workspace's ticket is added by
              reference. Use --reference for a local ticket without moving it.
              Remove an offline reference by its issueId from show --json with --reference.
  milestone mv <ref> (--before R|--after R|--at N|--to <milestone>) [--base N]
  milestone stream ls <milestone>
  milestone stream add <milestone> (--epic <ref>|--workspace <slug>) --name <name> [--base N]
  milestone stream mv <milestone> <stream> (--before S|--after S|--at N) [--base N]
  milestone stream rm <milestone> <stream> [--base N]
              With coordination enabled, group existing work by workspace or
              named epic. The first matching epic wins. Select a stream by name
              or key from stream ls --json. Removing a stream keeps its tickets.
  milestone reorder <milestone> <r1,r2,...> [--base N]
              --base N is the members revision "show" printed; a stale base is
              refused (exit 7) and the order stands. Membership never changes an
              issue's parent, blockers, status or claim

The plan (in every workspace: the "idea" and "milestone" kinds and the horizons Now and
Next, which are milestones, are set up when a workspace is first opened)
  plan show                            the horizons in order with their late and
              not-started counts
  idea ls [--maturity M] [--horizon H] [--voided]
              ideas with stage, horizon and progress; ideas are
              never queued, checked out, picked by next or listed by ls. An idea has
              no ticket number until it is promoted; it has an idea number, I-<PREFIX>-<n>,
              from capture on, kept once promoted. Any <ref> takes it (I-STA-12, I-12),
              the ticket number once promoted, or the id.
              --horizon H (identifier or name) lists what H carries, sub-ideas
              following a parent on H included, and the dropped ideas on H.
              --voided: the voided ones instead, with who voided each, when and why
  idea new <title> [--brief T] [--parent REF] [--sparked-by TICKET]
              capture a raw idea (an agent captures raw ideas only): a brainstorm, or a new
              capability nobody planned (--sparked-by names the ticket whose work turned it
              up, shown on both records); a defect is a ticket (new), and what the ticket you
              hold needs is fixed in it. Only the person marks an idea shaped. Writing its plan
              sections, task rows, questions, decisions or linked research (anyone's) moves
              a raw idea to exploring; capture, import and title or brief edits do not
  idea show <ref>                       stage, windows, plan sections, questions, decisions, links
  idea plan <ref> [--goal T] [--context T|-] [--acceptance T]... [--dependency T]...
              [--out-of-scope T] [--risks T] [--source T]...
              write plan sections; a list flag given replaces that list whole
  idea task <ref> add|set|rm <key> [title] [--estimate E] [--depends K,K] [--acceptance T]
              [--owner O] [--notes T]
              one task breakdown row (key, title, estimate, depends-on, acceptance)
  idea import <file> [--parent REF] [--horizon H] [--maturity M]
              create an idea from a .md, .html or .jsx file, the original attached under
              Files; Markdown maps to its sections and task table (prints what it kept in
              Context instead of its section), HTML gives its title, JSX its file name.
              --maturity and --horizon are the person's (--person; a horizon takes a
              maturity past raw, and is named by its identifier); with no --maturity it
              waits to be classified: its step asks an agent to read the file, fill the
              plan and propose it shaped, or leave it raw with idea set --classified
  idea files [--json]                   plan files under the workspace root: Markdown in the root
              and everything under plans/ (in any case), or what the plan.discoveryPaths
              setting names; README, AGENTS, CLAUDE, CHANGELOG and their kind, _ templates,
              assets/ and handoffs are left out, and a folder with assets/ is one plan.
              Each reads new, imported, changed since import or ignored (by path and
              content hash), and done when its status or folder says so. Lists only:
              nothing is imported on its own
  idea files import <path>... [--maturity M] [--horizon H] --person
              import one or many listed plan files, all or none, each as an idea with its
              original (a folder: every file in it) under Files; the person's
  idea files ignore|unignore <path> --person
              stop listing a plan file as new, or list it again; the person's
  idea set <ref> [--title T] [--brief T]
              the agent's edits; with --person also --maturity raw|exploring|shaped|dropped,
              --horizon H|none, --parent REF|none, --start D|none, --target D|none,
              --before REF|end, and --delivered D [--note T] (it was delivered outside the
              tracker on day D: it reads shipped with no ticket) or --undelivered;
              --maturity shaped --person accepts a proposal, --dismiss-proposal --person
              sets it aside; --classified (anyone's) settles an import's classify step:
              the file was read and it stays raw on purpose. With the unifiedWorkflow
              experiment on, <ref> may be a plain epic (one with no idea behind it):
              --horizon H|none --person schedules it, and nothing else is set on it here
  idea propose <ref> [--note T]         propose a raw or exploring idea shaped (anyone's, held
              to the shaped gate): shown under Needs you until the person accepts or
              dismisses it; it never shapes the idea
  idea promote <ref>                    the idea becomes an epic on the same record and takes
              its ticket number, keeping its idea number; only a shaped idea offers it
  idea scaffold <ref> [--confirm FP]   without --confirm, the preview: the epic and every task it
              would make (estimate, blockers, acceptance, a context document each), what
              holds it back, and its fingerprint; --confirm FP makes exactly that preview
              and is refused when the plan changed since; a retry makes only what is missing.
              Each task keeps the idea and row it came from: show prints "from I-STA-n · row K".
              A sub-idea is scaffolded (or promoted) only once every idea above it is shaped
              and what it is blocked by has shipped; until then it reads "shaped · waiting on
              parent" and may still be scheduled on any horizon. A parent going back to
              exploring or dropped flags the tickets already scaffolded beneath it, never
              cancels them
  idea unscaffold <ref> [--reason R --person [--expect FINGERPRINT]]
              undo a scaffold made by mistake: void every task it made, here and under
              the sub-ideas scaffolded with it, take back the plan document and
              acceptance criteria it wrote unless somebody changed them, and make the
              epic the idea it was, under its idea number. Without --person: what it
              would take and what refuses it, nothing written, exit 2. Scaffolding
              again makes fresh tickets under the epic's old number; the voided ones do
              not come back. Labs experiment "retraction"
  idea convert <ref>                    a ticket that should have been an idea becomes a raw idea
              on the same record: its comments, documents, files and history stay, and its
              ticket number still names it. Its children become its sub-ideas. Refused,
              with the reasons, when it or anything under it is claimed, started, resolved,
              has a dependency, is queued, is in a milestone or is linked to an idea; a
              parent that is tracker work is left
  idea adopt <ref> <issue> [--research] link existing work to the idea; an exploring or shaped
              idea offers it (it then reads started), a raw one does not. --research
              links it as research or a POC instead: listed on its own, it does not
              start the idea or count toward its progress or horizon; a raw idea takes
              research too, which moves it to exploring
  idea unlink <ref> <issue>             remove a link, work or research
  idea block <ref> <idea>               the idea waits on another plan record: until that one has
              shipped (or is dropped) its Scaffold and Promote are refused and its plan
              step waits. Refused for itself, an idea above or beneath it, or a loop
  idea unblock <ref> <idea>             remove that edge. Text in the Dependencies section keeps
              naming records it waits on; only these edges hold Scaffold back
  idea ask <ref> <question>             add an open question
  idea resolve <ref> <n> [--reopen]     resolve question n (1-based)
  idea defer <ref> <n> [--reopen]       leave question n open on purpose: it no longer holds
              shaping back (shaping needs a goal, a task breakdown or a sub-idea that is not
              dropped, acceptance criteria, and every question answered or deferred)
  idea decide <ref> <decision>          record a decision
  idea reset-baseline <ref> --person    the current planned window becomes the baseline
  horizon ls [--archived]               the Roadmap's horizons; --archived lists the archived ones
  horizon new <name> [--date D] --person
  horizon set <ref> [--name N] [--date D|none] [--run work|goal|epic|none] [--goal TEXT]... [--no-goal] --person
  horizon mv <ref> (--before H|--end) --person
  horizon archive <ref> --person        done with it: moves to History; what it carries stays on it
  horizon unarchive <ref> --person      back on the Roadmap
  horizon rm <ref> --person             cancels the horizon; what it has not delivered becomes unscheduled.
              A horizon is a milestone: its ideas' work is its membership
              --person records a steering write as the person's, under the machine's
              configured humanName; maturity, horizons, dates and the baseline need it

The pickup queue
  queue [--all] [--effective]           the PLAN (what a human ordered), with each
              queued container's expansion indented under it and a "-> n" cue giving
              each leaf's EFFECTIVE position; --effective prints effective order with
              its eligibility column; --all keeps resolved entries visible
  overlaps [--json]                     live shared files, decisions and unchecked branches
  overlap defer|proceed <ref> --with <otherRef> --files p1,p2 --person
  next [--scope <ref|follow-ups>]       same as queue next
  queue next [--actor A] [--scope <ref|follow-ups>]
              the one row an agent should take, and every row it stepped over
              with why (resolved, gated, blocked, claimed); --scope limits both to
              an epic, milestone, parent or detached findings (follow-ups)
  queue add <ref> [--before R|--after R|--at N] [--base N] [-m note] [--override -m why]
              queue a task, an epic or a milestone; a container is never picked up
              itself, it expands to its open leaf work. With queue.requireEstimate
              on, work with no estimate is refused, naming it; a person queues it
              anyway with --override -m <why>, which is recorded
  queue rm <ref> [--base N]
  queue mv <ref> (--before R|--after R|--at N) [--base N]
  queue reorder <r1,r2,...> [--base N]  every entry, once, in the new order, atomically
  queue prune [--base N]                drop the done and cancelled entries
              --base N is the queue revision a listing printed; a stale base is
              refused (exit 7) and the order stands. With queue.policy = strict
              (see "staple settings"), an agent claiming a later row is refused
              out_of_order (exit 10) naming what to take; a human may step over the
              plan with "checkout <ref> --override -m <why>", which is recorded

Autopilot runs
  run start --scope <queue|follow-ups|ref> [--max-tickets N] [--until T] [--ceiling P [--ceiling-account A]] [--override -m why]
              [--followups park|drain_high|drain_all] [--followup-cap N]
              [--gate-owner W] [--goal-cap N] [--instructions <file>]...
              --instructions: this run's own instructions, handed to every ticket it takes
              one agent working the queue, follow-ups, an epic, a parent or a milestone,
              ticket after ticket; one live run per actor per scope. Under strict
              queue.policy it follows the whole plan unless started with --override.
              A milestone run is a goal run: it gates the milestone to W and ends goal_met
  run status [<run-id>] [--all]         a run and whether a stop rule trips now:
              stopped_by_human, touched_main_line, budget, failure_streak, scope_gone, vp_blocked,
              gate_pending, planning_needed, goal_met, scope_empty (staple run --help)
  run stop [<run-id>] [-m why]          stop a run, recorded as stopped_by_human
  run pause|resume [<run-id>]           hold a run without ending it, and let it go on
  run continue [--run <id>] [--outcome done|failed] [--reason R]
              after each ticket: record how it ended, then take (already claimed),
              wait (paused, waiting_on_others, out_of_order) or stop (a stop
              reason, or no_run)
  run drive [--run <id> | --scope <queue|follow-ups|ref> ...] --agent <claude|codex|custom>
              loop continue with a fresh headless agent session per ticket
              (staple run drive --help)

Documents & events
  plugins add <source> [--yes] [--json]   install a local directory or github:owner/repo@tag-or-full-commit
  plugins list [--json]                    list plugins on this computer
  plugins info <id> [--ws <slug>] [--json]  show source, content and access
  plugins enable <id> [--ws <slug>] [--yes] [--grant <name> | --grant-requested | --no-grants]
              Enable providers on this computer. Use --ws for commands and events.
  plugins grants <id> --ws <slug> [--grant <name>] [--revoke <name>] [--yes]
  plugins configure <id> --ws <slug> [--set key=value] [--config <file|->] [--yes]
              Enable also accepts these configuration flags. Use environment variable names for credentials.
  plugins disable <id> [--ws <slug>]       stop access immediately
  plugins remove <id> [--yes] [--purge-state] [--json]
              Remove the plugin. Keep cached links and connections.
              Local state stays unless you pass --purge-state.
  integrations <action>                connections, health, search, resolve, preview, link, create, unlink, refresh, stack, share, discover
              See staple integrations --help. Uses installed gh; no provider writes.

  file attach <ref> <path> [--caption C] [--filename N]
              attach a file; the type is sniffed from the bytes
  file ls <ref>                         list a ticket's files (metadata only)
  file get <id> --out <path>            write one file's bytes to a path
  file rm <id>                          remove a file
  doc <ref> <key>                       read (latest)
  doc <ref> <key> --put <file|->        write (--base N for optimistic concurrency)
              --instructions makes it an instruction document, delivered to every
              ticket beneath <ref> and to runs that take them; --no-instructions
              stops it being one; neither keeps what the current revision says
  doc <ref> <key> --revisions           history, a retraction marked
  doc <ref> <key> --revert N --reason R [--base N] [--person]
              write revision N forward as the current one, its instruction flag included
  doc <ref> <key> --retract --reason R [--base N] [--person]
              take the document out of everything that reads it, instructions too; the
              history keeps it. An agent reverts or retracts only its own document, on
              a ticket it holds; --person does it as you (needs humanName)
  doc <ref> <key> --restore [--reason R] --person
              bring a retracted document back as it last read, if it still fits the
              record. In a synced workspace these three may ask for a sync first. They are the
              Labs experiment retraction (exit 22 while it is off)
  instructions <ref> [--run <id>]       the instructions that apply to a ticket, nearest
              first: its own, its parents', its milestone's, then the run's
  events [--since N]                    workspace event log (blockers_resolved, ...)
  events --follow [--since N] [--interval MS] [--exec CMD] [--max N]
              tail new events (from the head of the log, or --since N);
              --exec runs CMD per event with the event JSON as the last argument
              and in $STAPLE_EVENT — a failing hook is logged, never fatal;
              --max N exits after N events (bounded runs, CI, tests)

UI
  open [--port 4400] [--single] [--new] [--browser|--no-browser]
              local web UI (board, tree, graph, detail) in the FOREGROUND, serving
              every workspace on this computer's list; inside a workspace, or with
              --ws <slug>, the browser opens on that workspace (/?ws=<slug>), and
              elsewhere on All workspaces (/); --single, --db <path>, STAPLE_DB or
              config openScope=workspace serve only the one workspace instead;
              --hub is kept as an alias for the default (it always serves every
              workspace, and warns that a --db beside it does not narrow it);
              when that page is already running from this staple home (it answers
              GET /api/health with your ui-token on the port), a launch from a
              terminal (or with --browser) opens it there, or prints its address
              with no display, and exits 0, with a notice if its version differs;
              --new starts another server anyway (--no-browser always starts
              one); Ctrl-C closes the server and every database handle; an
              implicit port that is busy falls back to a free one, an explicit
              --port collision fails; the browser follows config
              browser=auto|always|never
  ui [--port 4400] [--single]           compatibility alias for open

ACP agents
  acp [--harness ID] [--model M] [--provider P --account A] -- <executable> [args...]
              pass ACP over stdio and add staple MCP to sessions that lack it.
              Use an installed ACP command. Capture is opt-in with budget capture on.
  acp usage [--json]   latest 100 sessions, context, cumulative cost and reported turn tokens

Provider budget
  budget ingest --source claude-statusline|codex-rollout|manual|provider …
              record provider usage readings on this machine (opt-in: budget
              capture on; use --account or budget bind); staple budget --help
  budget [--account A] [--reserve P]    each account's current windows: latest reading,
              high-water remaining, status, and the provisional pressure (observed
              pace against the pace that keeps P% at the reset; default a
              provisional 20%); unknown is never shown as 0
  budget history --account A [--since T] [--limit N] [--cursor C]
              one account's readings, bounded, with capture gaps listed
  budget forget <reading-id>... [--yes]
              remove wrong readings; without --yes only the preview (each
              reading, its window, and the limit's current window and reading
              after); a window left empty goes and the one it displaced returns
  budget setup [--claude-account A] [--codex-account B] [--yes]
              one consent: capture on, bindings, the Claude status-line wrapper
              and the Codex watcher; without --yes only the plan. budget unsetup
              [--yes] reverses it exactly; budget status and budget collect

Durations (<dur>): 90s, 30m, 2h, 3d, or a bare number of seconds.
Claim liveness: in_progress rows show "held <dur> · silent <dur>" in ls/show; the
              same numbers ride in --json as "claim". Nothing expires a claim on
              its own — a takeover only ever happens because you asked for one.
Estimates:    --estimate takes a <dur> and is what makes estimate-vs-actual honest,
              so record it when you PLAN, not when you finish. Re-estimate later
              with "staple estimate <ref> <dur>". Actuals are derived
              from started_at/completed_at and never stored; show prints
              "time   est 2h · ran 3h10m" and --json carries "timing" (with
              children rollups over DIRECT children) beside the issue.

Global flags (before or after the command, with the same meaning):
              --db <path>, --ws <slug|prefix>  (default: walk up for .staple/staple.db,
                      then a legacy .tasks/tasks.db); doctor diagnoses that workspace
              --json  machine-readable output (store objects, full ISO-8601 timestamps;
                      events emits NDJSON; errors are single-line JSON on stderr)
              --agent <name>  who acts on any write; else $STAPLE_AGENT, else $USER.
                      A verb's own --author or --actor wins when given; after
                      run drive, --agent names the harness instead
              e.g.  staple --json --ws <slug> show <ref>
                    staple show <ref> --json --ws <slug>
                    staple --agent <name> --db <path> new "<title>" --json
                    staple doctor --ws <slug> --json
Workspace vocabulary
  statuses ls                           configured statuses, in configured order
  statuses add <id> --category C [--label L] [--after <id>]
              C is one of ${STATUS_CATEGORIES.join("|")}
              — every behaviour (checkout, derived epic status, resolved, pickup
              order) keys off the CATEGORY, never off the id
  statuses rename <id> --label "New Label"
  statuses recategorize <id> --category C
  statuses reorder a,b,c                 the new order, ALL of them; drives sort
  statuses rm <id> [--migrate-to <id>]   --migrate-to required while issues use it
  kinds ls|add|rename|reorder|rm         same verbs, no categories

Statuses (built-in seed; run "staple statuses ls" for this workspace's actual set):
          ${ISSUE_STATUSES.join(" ")}

Exit codes: 0 ok · 1 unknown · 2 validation · 3 not_found · 4 conflict
            5 duplicate · 6 cycle · 7 revision_conflict · 8 timeout (wait)
            9 gated (a review gate above this issue is unresolved — a human, not a retry)
            10 out_of_order (the pickup plan says something else comes first — take detail.expected[0])
            cloud sync: 11 auth · 12 forbidden · 13 revoked · 14 epoch_changed
            15 cursor_invalid · 16 payload_too_large · 17 schema_ahead · 18 protocol_unsupported
            19 rate_limited · 20 unavailable · 21 offline (19–21 are retryable; try again later)
            22 feature_off (a Labs experiment is off — a person turns it on, detail.enable)`;

/** Commands whose own module answers `--help` / `-h` with a page of its own. */
const OWN_HELP: ReadonlySet<string> = new Set(["integrations","branch","catchup","checkpoint","attempt", "attempts", "budget", "calibrate", "cloud", "compare", "flow", "forecast", "labs", "queue", "run", "timing"]);

/**
 * `staple <command> --help` for a command with no page of its own: its entries in HELP (every
 * line naming it, `start|checkout` style alternatives included, with their continuation
 * lines), so the answer can never disagree with `staple help`. Null for a word HELP does not
 * name.
 */
function commandHelp(command: string): string | null {
  // `kinds` is documented as "the same verbs" as `statuses`: its page shows them.
  const names = command === "kinds" ? ["kinds", "statuses"] : [command];
  const picked: string[] = [];
  let taking = false;
  for (const line of HELP.split("\n")) {
    const entry = /^  (\S+)/.exec(line);
    if (entry) {
      taking = entry[1]!.split("|").some((name) => names.includes(name));
      if (taking) picked.push(line);
    } else if (taking && /^ {3,}\S/.test(line)) {
      picked.push(line);
    } else {
      taking = false;
    }
  }
  if (picked.length === 0) return null;
  return `staple ${command} (from staple help, which lists every command, the global flags and the exit codes)\n\n${picked.join("\n")}`;
}

/** Whether argv asks for help: `--help` or `-h` anywhere before a `--`. */
function asksForHelp(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).some((arg) => arg === "--help" || arg === "-h");
}

/** argv as the dispatcher read it, once `main` has run (`normalizeArgv`); the sync trigger below keys off it. */
let invocation: NormalizedArgv | null = null;

/** The spellings that run the same command as another word, as the gate tables name it. */
const GATE_ALIASES: Readonly<Record<string, string>> = { start: "checkout", ui: "open" };

/**
 * The CLI's Labs gate: refuse a command `core/labs-gates.ts` names while its experiment is
 * off, before it parses or runs. Gated by the command word, never a guessed subcommand: a
 * command's options may come before its subcommand, and some run a default one. A workspace
 * flag is read from the workspace the command would resolve (its `--ws`/`--db`, else
 * `STAPLE_DB`/`STAPLE_WS`, else the directory); a computer flag opens none.
 */
function requireFlag(command: string, args: readonly string[]): void {
  const flag = featureGate("cli", GATE_ALIASES[command] ?? command);
  if (!flag) return;
  assertFeatureGate(flag, () => resolveWorkspace(workspaceFlags(args)).store);
}

/** `--ws` and `--db` as a command's own parser reads them, spaced or with `=`, up to a `--`. */
function workspaceFlags(args: readonly string[]): { ws?: string; db?: string } {
  const out: { ws?: string; db?: string } = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--") break;
    const match = /^--(ws|db)(?:=(.*))?$/s.exec(arg);
    if (!match) continue;
    const value = match[2] ?? args[index + 1];
    if (match[2] === undefined) index += 1;
    if (value !== undefined) out[match[1] as "ws" | "db"] = value;
  }
  return out;
}

// These command modules open their own workspace synchronously. Only share the git cache.
async function primeCommandReviews(args: string[]) {
  const { store } = resolveWorkspace(workspaceFlags(args));
  try { await primeReviewContext(store); }
  finally { store.db.close(); }
}

async function main() {
  const argv = process.argv.slice(2);
  if (isVersionRequest(argv)) return printVersion(argv);
  // The global flags mean the same on either side of the command (src/cli-global-flags.ts).
  invocation = normalizeArgv(argv);
  const { command, args: rest } = invocation;
  if (command === "migrate-check") {
    const { values } = parseArgs({ args: rest, options: {
      db: { type: "string" }, hub: { type: "boolean" }, json: { type: "boolean" },
    } });
    if (!values.db || !values.json) throw new StapleError("validation", "Expected migrate-check --db <copy> [--hub] --json");
    const { migrateCheck } = await import("./core/updates/rehearsal.js");
    outJson(migrateCheck(values.db, values.hub === true));
    return;
  }
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(HELP);
    return;
  }
  // Before any workspace is resolved or anything runs: help answers anywhere, and never acts.
  if (command !== undefined && !OWN_HELP.has(command) && asksForHelp(rest)) {
    const page = commandHelp(command);
    if (page !== null) {
      console.log(page);
      return;
    }
  }
  /**
   * A bare `staple` is no longer help.
   *
   * Plan §1: bare `staple` "composes setup and open" — initialize this project
   * when needed, then run the UI. A1 pinned the old behaviour with a note saying
   * this assertion was "EXPECTED to be rewritten by A6, deliberately, rather
   * than to break by surprise"; this is that rewrite. `staple help` and
   * `staple --help` still print the same help text they always did, which is
   * where a reader who typed `staple` expecting a command list is sent.
   */
  if (!command || command === "--yes") {
    // `--yes` is the bare command's one flag (D5): `staple --yes` — and
    // therefore `npx staple-cli --yes` — is still the bare lifecycle, just with
    // the questions answered up front. Any other leading flag is a global flag
    // (normalizeArgv) or refused as not being one.
    const { runBareCommand } = await import("./commands/bare.js");
    await runBareCommand(command ? [command, ...rest] : rest, { token: persistentUiToken() });
    return;
  }

  /**
   * The goal-run gate marker is reserved (`assertNotReservedActor`): refused as $STAPLE_AGENT,
   * as any flag that names who acts, and as the $USER fallback when neither is given, before
   * any command runs.
   */
  // `--agent`, on either side of the command, is $STAPLE_AGENT for this process: every verb's
  // own fallback (`agentName` and each module's) reads it, and a child process inherits it.
  if (invocation.agent !== undefined) process.env.STAPLE_AGENT = invocation.agent;
  assertNotReservedActor(process.env.STAPLE_AGENT);
  let named = invocation.agent !== undefined;
  for (const [index, arg] of rest.entries()) {
    if (command === "acp" && arg === "--") break;
    const flag = /^--(actor|agent|author|by)(?:=(.*))?$/.exec(arg);
    if (flag) {
      named = true;
      assertNotReservedActor(flag[2] ?? rest[index + 1]);
    }
  }
  // With neither, the actor is $USER (`agentName` and every command's own fallback).
  if (!named && process.env.STAPLE_AGENT === undefined) assertNotReservedActor(process.env.USER);

  // Behind a Labs experiment that is off: refused before the command runs. Help never acts,
  // so a command with its own help page still answers it.
  if (!asksForHelp(rest)) requireFlag(command, rest);

  // Ticket edits always name a status or paths. Machine updates have no workspace sync trigger.
  if (command === "update" && !rest.some(arg => /^--(status|paths)(=|$)/.test(arg))) {
    invocation = null;
    const { runUpdateCommand } = await import("./commands/update.js");
    return runUpdateCommand(rest);
  }

  const common = {
    db: { type: "string" as const },
    ws: { type: "string" as const },
    json: { type: "boolean" as const },
    "ack-renumber": { type: "boolean" as const },
  };

  switch (command) {
    case "acp": {
      const { runAcpCommand } = await import("./commands/acp.js");
      await runAcpCommand(rest);
      break;
    }
    case "guide": {
      const { runGuideCommand } = await import("./commands/guide.js");
      runGuideCommand(rest);
      break;
    }
    case "backup": {
      const { runBackupCommand } = await import("./commands/backup.js");
      runBackupCommand(rest);
      break;
    }
    case "init": {
      // Setup only — src/commands/init.ts does not import the UI server, so
      // "init never opens the UI" is structural rather than remembered.
      const { runInitCommand } = await import("./commands/init.js");
      runInitCommand(rest);
      break;
    }

    case "create":
    case "new": {
      const { values, positionals } = parseArgs({
        args: findingBlocksArgs(rest),
        allowPositionals: true,
        options: {
          ...common,
          description: { type: "string", short: "d" },
          priority: { type: "string", short: "p" },
          parent: { type: "string" },
          assignee: { type: "string" },
          "blocked-by": { type: "string" },
          status: { type: "string" },
          kind: { type: "string" },
          criteria: { type: "string" },
          estimate: { type: "string" },
          "no-estimate": { type: "boolean" },
          "allow-duplicate": { type: "boolean" },
          paths: { type: "string", multiple: true },
          "found-in": { type: "string" },
          blocks: { type: "string" },
        },
      });
      const title = positionals.join(" ");
      const { store } = getStore(values);
      const issue = store.createIssue({
        paths: pathList(values.paths),
        foundIn: values["found-in"],
        // A bare `--blocks` arrives as "" (findingBlocksArgs): the found-in ticket itself.
        blocks: values.blocks === undefined ? undefined : values.blocks === "" ? true : values.blocks,
        title,
        description: values.description,
        estimatedSeconds: estimateOption(values.estimate, values["no-estimate"]) ?? null,
        priority: values.priority as never,
        parent: values.parent,
        assignee: values.assignee,
        status: values.status as never,
        kind: values.kind,
        blockedBy: values["blocked-by"]?.split(",").map((s) => s.trim()).filter(Boolean),
        acceptanceCriteria: values.criteria?.split(";").map((s) => s.trim()).filter(Boolean),
        allowDuplicate: values["allow-duplicate"],
        createdBy: agentName(),
      });
      if (values.json) {
        outJson(issue);
        break;
      }
      console.log(line(issue));
      break;
    }

    case "ls": {
      const { values } = parseArgs({
        args: rest,
        options: {
          ...common,
          status: { type: "string" },
          kind: { type: "string" },
          assignee: { type: "string" },
          q: { type: "string", short: "q" },
          all: { type: "boolean" },
          mine: { type: "boolean" },
          voided: { type: "boolean" },
        },
      });
      const { store } = getStore(values);
      // `--mine`: everything not assigned to ANOTHER member — yours, unassigned, and
      // agents' — from the member list on this machine. Refused without one.
      const mineLens = values.mine === true ? requireMineLens(store.members()) : null;
      const listed = store.listIssues({
        status: values.status?.split(",").map((s) => s.trim()) as never,
        // Comma-separated, for symmetry with --status. `--kind epic` is the
        // acceptance case; `--kind bug,chore` falls out of the same split.
        kind: values.kind?.split(",").map((s) => s.trim()).filter(Boolean),
        assignee: values.assignee,
        q: values.q,
        includeResolved: values.all,
        voided: values.voided,
      });
      const { mine: issues, hidden } = mineLens ? splitMine(mineLens, listed) : { mine: listed, hidden: [] };
      // One batched query per fact for the whole list, never one per row.
      const ids = issues.map((i) => i.id);
      const claims = store.claimActivityFor(ids);
      const gates = store.gateFor(ids);
      const queued = store.queuedByFor(ids);
      if (values.json) {
        // Additive: every existing issue field is still at the top level, with
        // `claim` alongside (null unless the row is actually held), and `gate` /
        // `queuedBy` as further siblings on the same principle.
        outJson(
          issues.map((i) => ({
            ...i,
            claim: claims.get(i.id) ?? null,
            gate: gates.get(i.id) ?? null,
            queuedBy: queued.get(i.id) ?? null,
          })),
        );
        break;
      }
      const shared = sharedLineOf(store);
      if (shared !== null) console.log(shared);
      if (issues.length === 0) console.log(values.voided ? "(nothing is voided)" : "(no issues)");
      const cues = voidedCues(store, issues);
      for (const issue of issues) {
        const claim = claims.get(issue.id);
        console.log(
          kindLine(
            issue,
            (claim
              ? ` · held ${formatAgo(claim.heldSeconds)} · silent ${formatAgo(claim.idleSeconds)}`
              : "") + gateCue(gates.get(issue.id) ?? null, queued.get(issue.id) ?? null) + (cues.get(issue.id) ?? ""),
          ),
        );
      }
      for (const { name, count } of hidden) console.log(`${count} assigned to ${name} not shown`);
      break;
    }

    case "explain": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: common });
      const ref = requireRef(positionals[0], "explain");
      if (positionals.length > 1) throw new StapleError("validation", "explain takes one ticket");
      const result = explainBlockers(getStore(values).store, ref);
      if (values.json) return outJson(result);
      if (!result.chains.length && !result.truncated) console.log(`${result.identifier} has no open blockers.`);
      for (const chain of result.chains) {
        const status = chain.status?.replaceAll("_", " ");
        const where = chain.workspace ? "in " + chain.workspace : "another workspace";
        const detail = chain.end === "root" ? `${status}, ${chain.owner ? "@" + chain.owner : "unassigned"}`
          : chain.end === "external" ? `${status}, ${where}`
          : chain.end === "unavailable" ? `unavailable, ${where}` : chain.end;
        console.log(`${chain.path.join(" <- ")} (${detail})${chain.title ? " " + chain.title : ""}`);
      }
      if (result.truncated) console.log("Traversal limit reached. Some chains are missing.");
      break;
    }

    case "show": {
      const { values, positionals } = parseArgs({
        args: rest, allowPositionals: true,
        options: { ...common, run: { type: "string" }, "comments-before": { type: "string" }, "records-before": { type: "string" }, retracted: { type: "boolean" } },
      });
      const ref = requireRef(positionals[0], "show");
      const before = (flag: "comments-before" | "records-before"): number | undefined => {
        const raw = values[flag];
        if (raw !== undefined && (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))) {
          throw new StapleError("validation", `--${flag} requires a positive integer`);
        }
        return raw === undefined ? undefined : Number(raw);
      };
      const commentsBefore = before("comments-before");
      const recordsBefore = before("records-before");
      const { store } = getStore(values);
      await primeReviewContext(store, ref);
      const ctx = store.context(ref, {
        runId: instructionRunId(store, ref, values.run),
        commentsBefore,
        recordsBefore,
      });
      const dependencies = store.agentContextCoordination(ctx.issue);
      // Only when asked: what was taken out of the context is not part of it.
      const retracted = values.retracted ? store.retractedOutput(ctx.issue.id) : null;
      if (values.json) {
        // Mirrors MCP get_task: claim, the gate pair and the timing pair ride
        // alongside the context, from the same store expressions get_task
        // spreads. `kindAppearance` is the one field this surface carries that
        // get_task does not — see the note on it, and src/mcp.ts's get_task.
        outJson({
          ...ctx,
          claim: store.claimActivity(ctx.issue.id),
          /**
           * The CANONICAL appearance of this issue's kind (R5e, STA-185).
           *
           * `issue.kind` is a string id, so a consumer that wants to draw the
           * ticket had to fetch `kinds ls --json` and join by hand. This is that
           * join, done once, on the detail surface — the same record
           * `store.kindAppearance()` serves to `/api/settings` and `list_kinds`,
           * so the terminal, the web app and an MCP client all read one answer.
           *
           * Beside `kind` rather than replacing it: `kind` is a documented string
           * in every payload of this tool, and turning it into an object here
           * would be a breaking change on the one surface scripts read most.
           * Deliberately NOT added to `ls --json` rows either — appearance is a
           * property of the KIND, not of the issue, and repeating it on every row
           * of a thousand-issue list is a payload that says the same six things
           * over and over.
           */
          kindAppearance: store.kindAppearance(ctx.issue.kind),
          // The hub's links into this ticket (`staple link`), as get_task names them.
          ...dependencies,
          gate: store.gate(ctx.issue.id),
          queuedBy: store.queuedBy(ctx.issue.id),
          ...store.detailTiming(ctx.issue.id),
          attempts: store.attemptSummary(ctx.issue.id),
          orchestration: store.orchestrationSummary(ctx.issue.id),
          planSummary: store.planSummary(ctx.issue.id),
          // A parent's pull requests and every descendant's, as get_task carries them; absent on a leaf.
          ...subtreePullRequestsField(store, ctx.issue.id),
          ...(retracted ? { retracted } : {}),
        });
        break;
      }
      const i = ctx.issue;
      const claim = store.claimActivity(i.id);
      const timing = store.timing(i.id);
      // Led by the kind glyph, like the rows below it (STA-185): the detail header is
      // the one line of this surface a reader scans, and it should carry the same mark
      // the list carried for the same ticket.
      // A promoted idea's kept number sits beside its ticket number (`idea-numbers.ts`).
      const kept =
        (i.ideaNumber !== undefined && i.ideaNumber !== i.identifier ? ` · ${i.ideaNumber}` : "") +
        // And a converted idea's kept ticket number beside its idea number.
        (i.ticketNumber !== undefined ? ` · was ${i.ticketNumber}` : "");
      console.log(`${kindGlyph(i.kind)} ${i.identifier}${kept} · ${i.title}`);
      const voided = voidedLine(store, i);
      if (voided !== null) console.log(voided);
      if (i.paths?.length) console.log("paths " + i.paths.join(", "));
      // `kind` is unconditional here — unlike `line()`, which suppresses the
      // default. This is the detail surface: "it is a task" is a fact somebody
      // asked for by name, and leaving it out would make its absence ambiguous
      // between "task" and "this build does not know about kinds".
      console.log(`status ${i.status} (v${i.statusVersion}) · kind ${i.kind} · priority ${i.priority}${i.assignee ? ` · @${i.assignee}` : ""}${i.checkoutAgent ? ` · held by ${i.checkoutAgent}` : ""}`);
      if (claim) {
        console.log(
          `claim  held ${formatAgo(claim.heldSeconds)} · silent ${formatAgo(claim.idleSeconds)} (last activity ${claim.lastActivityAt.slice(0, 19)}Z)`,
        );
      }
      // Execution attempts, only once there is one (`staple attempts <ref>` lists them all).
      const attempts = store.attemptSummary(i.id);
      if (attempts.count > 0) {
        console.log(`attempts ${attempts.count}${attempts.current ? ` · current ${attemptLine(attempts.current)}` : ""}`);
        if (attempts.last) console.log(`  last ${attemptLine(attempts.last)}`);
      }
      /**
       * Its own line, beside `claim`, and emitted only when there is something
       * to say — so an issue with neither an estimate nor a start renders
       * exactly as it always did.
       *
       * Deliberately NOT folded into `ls`'s row: `line()` is shared by nine
       * commands and its columns are already full, and this is the surface
       * built for detail. `--json` carries the full rollup for anything that
       * wants to do arithmetic.
       */
      const timingParts: string[] = [];
      if (timing.estimatedSeconds != null) timingParts.push(`est ${formatDuration(timing.estimatedSeconds)}`);
      /**
       * `ran` prints the HEADLINE `activeSeconds`, which for a parent is its
       * children's aggregate — so it is labelled `aggregated` there rather than
       * left to read as an epic's own stopwatch, which is exactly the lie STA-90
       * removed. `children ran` still follows for the audit trail.
       */
      if (timing.activeSeconds != null) {
        timingParts.push(
          `ran ${formatDuration(timing.activeSeconds)}${timing.childCount > 0 ? " (aggregated)" : ""}`,
        );
      }
      // Only when nonzero, and never folded into `ran`: review is a queue, not
      // execution. See IssueTiming.reviewSeconds.
      if (timing.reviewSeconds) timingParts.push(`review ${formatDuration(timing.reviewSeconds)}`);
      if (timing.childrenEstimatedSeconds != null) {
        timingParts.push(`children est ${formatDuration(timing.childrenEstimatedSeconds)}`);
      }
      /**
       * The recursive plan (STA-192), one segment per parent. A parent with no
       * estimate of its own says where its plan came from and how much of the
       * subtree fed it; one that HAS an estimate keeps `est` as the plan and
       * shows the bottom-up number beside it, so a disagreement is visible
       * rather than one side quietly winning. A leaf adds nothing.
       */
      const plan = timing.subtreePlan;
      if (plan.source === "descendants" && plan.estimatedSeconds != null) {
        timingParts.push(
          `plan ${formatDuration(plan.estimatedSeconds)} (${plan.contributingCount} of ${plan.contributingCount + plan.unplannedCount} units planned)`,
        );
      } else if (plan.source === "own" && plan.descendantsEstimatedSeconds != null) {
        timingParts.push(
          `descendants est ${formatDuration(plan.descendantsEstimatedSeconds)} (${plan.contributingCount} of ${plan.contributingCount + plan.unplannedCount} units planned)`,
        );
      }
      if (timing.childrenActiveSeconds != null) {
        timingParts.push(`children ran ${formatDuration(timing.childrenActiveSeconds)}`);
      }
      // The clock stopped here, and it is not `now`. Said out loud so nobody
      // reads a frozen number as a live one.
      if (timing.countedThrough) {
        timingParts.push(`counted through ${timing.countedThrough.slice(0, 19)}Z`);
      }
      if (timing.approximate && timingParts.length > 0) timingParts.push("approx");
      if (timingParts.length > 0) console.log(`time   ${timingParts.join(" · ")}`);
      // The certified plan of a parent (`staple compare`): labor with coverage, and the path.
      // Only once something beneath is planned, so an unplanned parent renders as it always did.
      const planSummary = store.planSummary(i.id);
      if (planSummary && planSummary.coverage.planned > 0) for (const line of planLines(planSummary)) console.log(line);
      if (ctx.ancestors.length > 0) {
        console.log(`path   ${[...ctx.ancestors.map((a) => a.identifier), i.identifier].join(" > ")}`);
      }
      // The branch the work lives on (`staple branch`, `staple checkpoint --branch`), only when one is recorded.
      // Where the ticket is in its flow, only once it is on one.
      if (ctx.flow) {
        const { ticketFlowLines } = await import("./commands/flow.js");
        const [place, ...notices] = ticketFlowLines({ ...ctx, flow: ctx.flow });
        console.log(`flow   ${versionWords(ctx.flow)} · ${place}`);
        for (const line of [...notices, ...stageLines({ ...ctx, flow: ctx.flow, stage: ctx.stage! })]) console.log(`       ${line}`);
      }
      const branch = ticketBranch(store, i.id);
      if (branch) console.log(`branch ${branch.name}${branch.base ? ` · base ${branch.base}` : ""}${branch.source === "comment" ? " (from a comment)" : ""}`);
      // A parent's pull requests and its descendants', each with the tickets it is recorded on.
      const subtree = subtreePullRequests(store, i.id);
      if (subtree?.length) {
        console.log("pull requests (this ticket and its descendants):");
        for (const pr of subtree) {
          const checks = checksPhrase(pr.checks);
          console.log(`  ${(pr.state ?? "unknown").padEnd(7)} ${pr.key}${pr.title ? `  ${pr.title}` : ""}${checks ? ` · ${checks}` : ""} · ${pr.tickets.map((t) => t.identifier).join(", ")}`);
        }
      }
      if (i.description) console.log(`\n${i.description}`);
      if (i.acceptanceCriteria?.length) {
        const marks = ctx.criteriaMarks;
        console.log(`\nacceptance criteria:${marks ? ` ${marks.counts.met}/${marks.counts.total} met` : ""}`);
        for (const text of marks ? marksLines(marks) : i.acceptanceCriteria.map((c) => `  - ${c}`)) console.log(text);
      }
      if (ctx.instructions.length > 0) {
        console.log("\ninstructions (follow these while you work it):");
        console.log(indentBlock(renderInstructions(ctx.instructions), "  "));
      }
      if (i.pickupHold) console.log(`\non hold for ${i.pickupHold.owner}: ${i.pickupHold.action}`);
      if (i.status === "blocked" && (i.unblockOwner || i.unblockAction)) {
        console.log(`\nunblock: ${i.unblockOwner ?? "?"} must ${i.unblockAction ?? "?"}`);
      }
      /**
       * The gate gets its own line rather than a suffix on the status line: it
       * is the single most consequential fact on a parked ticket — nothing
       * underneath it can be picked up — and burying it after the priority is
       * how it gets skimmed past.
       *
       * Printed for a RESOLVED gate too, because "VP approved this an hour ago"
       * is exactly what somebody re-reading the ticket needs, and a gate that
       * vanishes the moment it is answered leaves no trace of the review at all.
       */
      const gate = store.gate(i.id);
      if (gate) {
        const resolved = gate.resolvedAt
          ? ` · ${gate.state} by ${gate.resolvedBy ?? "?"} ${gate.resolvedAt.slice(0, 19)}Z`
          : "";
        console.log(
          `\ngate:  ${gate.state === "pending" ? `awaiting ${gate.owner}` : `${gate.owner}`}${resolved} (requested ${gate.requestedBy ?? "?"} ${gate.requestedAt.slice(0, 19)}Z)`,
        );
      }
      if (ctx.gateReleases) printGateReleases(ctx.gateReleases);
      const queuedBy = store.queuedBy(i.id);
      if (queuedBy) {
        console.log(
          `queued: behind ${queuedBy.identifier}, awaiting approval by ${queuedBy.owner} — checkout is refused until then`,
        );
      }
      if (ctx.blockedBy.length) {
        console.log(`\nblocked by: ${ctx.blockedBy.map((b) => `${b.identifier}(${b.status})`).join(", ")}`);
      }
      const { crossBlockers, coordination } = dependencies;
      for (const guidance of coordination?.guidanceLines ?? []) console.log(guidance);
      for (const reason of coordination?.contracts ?? []) console.log(reason);
      if (crossBlockers.length) {
        const holding = holdingCrossBlockers(crossBlockers);
        console.log(
          `${ctx.blockedBy.length ? "" : "\n"}blocked across repositories by: ${crossBlockers
            .map((b) => (b.unresolvable ? describeCrossBlocker(b) : `${describeCrossBlocker(b)} (${b.status})`))
            .join(", ")}${holding.length ? " — checkout is refused until they resolve" : ""}`,
        );
      }
      if (ctx.blocks.length) {
        console.log(`blocks:     ${ctx.blocks.map((b) => `${b.identifier}(${b.status})`).join(", ")}`);
      }
      if (ctx.foundIn) {
        console.log(`found in:   ${ctx.foundIn.identifier}(${ctx.foundIn.status}) as a ${ctx.foundIn.disposition}`);
      }
      if (ctx.findings.length) {
        console.log(`findings:   ${ctx.findings.map((f) => `${f.identifier}(${f.status}, ${f.disposition})`).join(", ")}`);
      }
      if (ctx.scaffoldedFrom) {
        console.log(`${scaffoldedFromWords(ctx.scaffoldedFrom)}: ${ctx.scaffoldedFrom.title}`);
        if (ctx.scaffoldedFrom.parentUnsettled) console.log(`flagged:    ${parentUnsettledWords(ctx.scaffoldedFrom.parentUnsettled)} since this was scaffolded; nothing was cancelled`);
      }
      if (ctx.sparkedBy) {
        console.log(`sparked by: ${ctx.sparkedBy.identifier}(${ctx.sparkedBy.status}) ${ctx.sparkedBy.title}`);
      }
      if (ctx.sparked.length) {
        console.log(`sparked:    ${ctx.sparked.map((idea) => `${sparkedIdeaWords(idea)} ${idea.title}`).join(", ")}`);
      }
      if (ctx.children.length) {
        console.log("\nchildren:");
        // The same batched pair `ls` uses, so a child reads identically here and
        // in a list — the cue is the row's, not the surface's.
        const childIds = ctx.children.map((c) => c.id);
        const childGates = store.gateFor(childIds);
        const childQueued = store.queuedByFor(childIds);
        for (const child of ctx.children) {
          console.log(
            `  ${kindLine(child, gateCue(childGates.get(child.id) ?? null, childQueued.get(child.id) ?? null))}`,
          );
        }
      }
      if (ctx.documents.length) {
        console.log(`\ndocuments: ${ctx.documents.map((d) => `${d.key}@r${d.currentRevision}`).join(", ")}`);
      }
      if (ctx.attachments.length) {
        console.log("\nfiles:");
        for (const file of ctx.attachments) {
          console.log(`  ${file.filename}  ${file.mediaType}  ${file.size}  ${file.byteSync}  ${file.sha256}`);
        }
      }
      if (ctx.flowRecords) {
        const { recordLines } = await import("./commands/flow-records.js");
        const lines = recordLines(ctx.flowRecords);
        const { page } = ctx.flowRecords;
        console.log(page ? `\nreviews and checks ${page.before + 1}–${page.before + lines.length} of ${page.total}:` : "\nreviews and checks:");
        if (page?.before) console.log(`  Older ones: rerun with --records-before ${page.before}`);
        console.log(lines.join("\n"));
      }
      if (ctx.comments.length) {
        const page = ctx.commentPage;
        console.log(page ? `\ncomments ${page.before + 1}–${page.before + ctx.comments.length} of ${page.total}:` : "\ncomments:");
        if (page?.before) console.log(`  Older comments: rerun with --comments-before ${page.before}`);
        // The id is what `staple comment retract` takes, so it is worth its width only while that works.
        const ids = store.labFlagState("retraction").effective;
        for (const c of ctx.comments) {
          console.log(`  [${c.createdAt.slice(0, 16)}] ${c.author} (${c.authorType})${ids ? ` ${c.id}` : ""}: ${c.body}`);
        }
      }
      if (retracted) {
        const { printRetracted } = await import("./commands/comment-retraction.js");
        printRetracted(retracted);
      }
      break;
    }

    case "attempt": {
      const { runAttemptCommand } = await import("./commands/attempt.js");
      runAttemptCommand(rest);
      progressAdvisory(rest, true);
      break;
    }

    case "compare": {
      const { runCompareCommand } = await import("./commands/compare.js");
      runCompareCommand(rest);
      break;
    }

    case "timing": {
      const { runTimingCommand } = await import("./commands/timing.js");
      runTimingCommand(rest);
      break;
    }

    case "calibrate": {
      const { runCalibrateCommand } = await import("./commands/calibrate.js");
      runCalibrateCommand(rest);
      break;
    }

    case "forecast": {
      const { runForecastCommand } = await import("./commands/forecast.js");
      runForecastCommand(rest);
      break;
    }

    case "attempts": {
      const { runAttemptsCommand } = await import("./commands/attempts.js");
      runAttemptsCommand(rest);
      break;
    }

    case "checkout":
    case "start": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common,
          agent: { type: "string" },
          "steal-if-stale": { type: "string" },
          override: { type: "boolean" },
          message: { type: "string", short: "m" },
          ...ATTEMPT_OPEN_OPTIONS,
        },
      });
      const ref = requireRef(positionals[0], command);
      const { store } = getStore(values);
      await primeReviewContext(store, ref);
      const stale = values["steal-if-stale"];
      const before = stale === undefined ? null : store.claimActivity(ref);
      let onFlow = false;
      const issue = store.checkoutIssue(ref, agentName(values.agent), undefined, {
        onFlow: () => { onFlow = true; },
        stealIfIdleSeconds:
          stale === undefined ? undefined : parseDuration(stale, "steal-if-stale"),
        /**
         * The human override (design/queue.md). `--override` alone reaches the
         * store as an EMPTY reason and is refused there rather than here, so the
         * "a reason is mandatory" rule has exactly one implementation and MCP,
         * HTTP and the CLI cannot disagree about it.
         */
        overrideReason: values.override === true ? (values.message ?? "") : undefined,
        attempt: attemptOptionsFrom(values),
        stamp: () => sessionStamp(),
      });
      const instructions = store.instructions(issue.id);
      const nudge = worklogNudge(store, issue.identifier, issue.checkoutAgent);
      const stage = onFlow ? stageBlock(store, issue.id) : null;
      if (values.json) {
        outJson({ ...withAttempt(store, issue), instructions, ...stage, ...nudge });
        break;
      }
      printWorklogNudge(nudge);
      printPickup(issue);
      // Name whose work was taken: a silent "claimed" would hide the takeover.
      const stolen = before && before.heldBy !== issue.checkoutAgent;
      console.log(
        stolen
          ? `stole ${line(issue)} (was ${before.heldBy}, silent ${formatAgo(before.idleSeconds)})`
          : issue.waitsOnPerson ? `not claimed: ${line(issue)}\n${issue.waitsOnPerson}` : `claimed ${line(issue)}`,
      );
      if (instructions.length > 0 && !issue.waitsOnPerson) {
        console.log("\ninstructions (follow these while you work it):");
        console.log(indentBlock(renderInstructions(instructions), "  "));
      }
      if (stage && !issue.waitsOnPerson) console.log(`\nits flow (do what the stage asks, then record what came of it):\n${indentBlock(blockText(stage), "  ")}`);
      break;
    }

    case "done":
    case "cancel": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, "behind-reason": { type: "string" }, agent: { type: "string" }, person: { type: "boolean" }, message: { type: "string", short: "m" }, ...ATTEMPT_OPEN_OPTIONS, ...ATTEMPT_END_OPTIONS },
      });
      const ref = requireRef(positionals[0], command);
      const { store } = getStore(values);
      const by = await deciding(values);
      if (command === "done" && !flowDecides(store, { ref, status: "done" }, by)) assertHandoffWorklog(store, ref, by.actor, "done");
      const issue = await completeWithHub(
        store,
        ref,
        command === "done" ? "done" : "cancelled",
        values.message,
        undefined,
        by,
        attemptOptionsFrom(values),
        values["behind-reason"] ?? values.message,
      );
      if (values.json) {
        outJson(withAttempt(store, issue));
        break;
      }
      await printMoved(issue);
      break;
    }

    case "update":
    case "status": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common,
          agent: { type: "string" },
          person: { type: "boolean" },
          status: { type: "string" },
          paths: { type: "string", multiple: true },
          "behind-reason": { type: "string" },
          message: { type: "string", short: "m" },
          estimate: { type: "string" },
          "no-estimate": { type: "boolean" },
          ...ATTEMPT_OPEN_OPTIONS,
          ...ATTEMPT_END_OPTIONS,
        },
      });
      const paths = pathList(values.paths);
      if (command === "update") {
        if (positionals.length !== 1 || (!values.status && !paths)) throw new StapleError("validation", "usage: staple update <ref> --status <status> or --paths <p1,p2>");
        if (!values.status) {
          const { store } = getStore(values);
          const issue = store.updateIssue(positionals[0]!, { paths, comment: values.message,
            estimatedSeconds: estimateOption(values.estimate, values["no-estimate"]) }, agentName(values.agent));
          if (values.json) outJson(withAttempt(store, issue));
          else console.log(line(issue));
          break;
        }
        positionals.push(values.status);
      }
      if (positionals.length < 2 || !positionals[0]!.trim() || !positionals[1]!.trim()) {
        throw new StapleError("validation", "usage: staple status <ref> <status>");
      }
      const { store } = getStore(values);
      const target = positionals[1]! as IssueStatus;
      /**
       * A move can re-estimate in the same write: `staple status STA-42
       * in_progress --estimate 2h` is the natural moment for one. A same-status
       * write with `--estimate` still sets the estimate without moving the ticket
       * (a no-op transition, not an error) and is kept for scripts that already
       * say it, but it is no longer the documented form: an estimate-only change
       * is `staple estimate <ref> <dur>`, which does not make the caller restate
       * a status it did not mean to touch.
       */
      const estimatedSeconds = estimateOption(values.estimate, values["no-estimate"]);
      const attempt = attemptOptionsFrom(values);
      const by = await deciding(values);
      if (!flowDecides(store, { ref: positionals[0]!, status: target }, by)) assertHandoffStatus(store, positionals[0]!, target, by.actor);
      const issue =
        // By category, as MCP does: a workspace's own finished status wakes its dependents too.
        store.isResolvedStatus(target)
          ? await completeWithHub(store, positionals[0]!, target, values.message, estimatedSeconds, by, attempt,
              values["behind-reason"] ?? values.message, paths)
          : await writeStatus(
              store,
              positionals[0]!,
              { status: target, paths, comment: values.message, ...(estimatedSeconds === undefined ? {} : { estimatedSeconds }) },
              by,
              attempt,
            );
      if (values.json) {
        outJson(withAttempt(store, issue));
        break;
      }
      await printMoved(issue);
      break;
    }

    case "estimate": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, agent: { type: "string" }, clear: { type: "boolean" } },
      });
      const [ref, raw, ...extra] = positionals;
      const seconds = estimateVerbValue(ref, raw, extra, values.clear);
      const { store } = getStore(values);
      const result = store.setEstimate(ref!, seconds, agentName(values.agent));
      const estimateChange = { from: result.from, to: result.to, changed: result.changed };
      if (values.json) {
        outJson({ ...result.issue, estimateChange });
        break;
      }
      const said = (value: number | null) => (value === null ? "none" : formatDuration(value));
      console.log(
        line(
          result.issue,
          result.changed ? `  est ${said(result.from)} -> ${said(result.to)}` : `  est ${said(result.to)} (unchanged)`,
        ),
      );
      break;
    }

    case "release": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, agent: { type: "string" }, "if-stale": { type: "string" }, ...ATTEMPT_END_OPTIONS },
      });
      const ref = requireRef(positionals[0], "release");
      const { store } = getStore(values);
      const stale = values["if-stale"];
      // An issue a restore removed has no checkout or lease left: said, not refused.
      const gone = store.removedByRestore(ref);
      if (gone !== null) {
        if (values.json) outJson({ released: false, removedByRestore: gone });
        else console.log(gone.message);
        break;
      }
      assertHandoffWorklog(store, ref, agentName(values.agent), "release");
      const released = store.releaseIssue(ref, agentName(values.agent), {
        ifIdleSeconds: stale === undefined ? undefined : parseDuration(stale, "if-stale"),
        attempt: attemptOptionsFrom(values),
      });
      if (values.json) {
        outJson(withAttempt(store, released));
        break;
      }
      console.log(line(released));
      break;
    }

    /**
     * The three gate verbs (STA-143).
     *
     * Separate commands rather than flags on `status`, because `status` is a
     * statement about ONE row and each of these is a statement about a subtree:
     * `gate` queues everything underneath, `approve` releases it, and
     * `request-changes` sends the parent back while holding the queue. Folding
     * them into `status` would hide the blast radius behind a status word.
     */
    case "gate": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, blocks: { type: "string" }, owner: { type: "string" }, message: { type: "string", short: "m" }, recall: { type: "string" } },
      });
      const ref = requireRef(positionals[0], "gate");
      const { store } = getStore(values);
      if (ref === "check") {
        if (positionals.length !== 2 || values.recall || values.owner || values.message) {
          throw new StapleError("validation", "Use staple gate check <ref> [--blocks <names>].");
        }
        const blocks = values.blocks?.split(",").map(s => s.trim() as CoordinationFlowGateBlock) ?? COORDINATION_FLOW_GATE_BLOCKS;
        const result = await checkCoordinationFlowGates(store, positionals[1]!, blocks);
        if (values.json) outJson(result);
        else for (const item of result.results) console.log(`${item.block} · ${item.passed ? "passed" : "blocked"} · ${item.reason}`);
        break;
      }
      if (values.blocks !== undefined) throw new StapleError("validation", "--blocks requires gate check.");
      const recall = values.recall?.split(",").map(r => r.trim());
      if (recall && (recall.some(r => !r) || values.owner !== undefined || values.message !== undefined)) {
        throw new StapleError("validation", "Use gate <ref> --recall R1,R2 with only the tickets to recall.");
      }
      const issue = recall
        ? store.recallGate(ref, recall, agentName())
        : store.gateIssue(ref, { owner: values.owner ?? "", comment: values.message }, agentName());
      const gate = store.gate(issue.id);
      const gateReleases = store.gateReleasesOf(issue.id);
      if (values.json) {
        outJson({ ...issue, gate, ...(gateReleases.length ? { gateReleases } : {}), ...(recall ? { recalled: recall } : {}) });
        break;
      }
      console.log(line(issue, gateCue(gate, null)));
      if (recall) console.log(`Recalled: ${recall.join(", ")}`);
      printGateReleases(gateReleases);
      break;
    }

    case "approve": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common,
          children: { type: "string" },
          person: { type: "boolean" },
          message: { type: "string", short: "m" },
        },
      });
      const ref = requireRef(positionals[0], "approve");
      const { store } = getStore(values);
      const by = await deciding(values);
      const children = (values.children ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (children.length === 0 && await printStageDecision(store, ref, "approve", values, by)) break;
      const issue = store.approveGate(
        ref,
        { children: children.length > 0 ? children : undefined, comment: values.message, person: by.person ?? undefined },
        by.actor,
      );
      const gate = store.gate(issue.id);
      if (values.json) {
        outJson({ ...issue, gate, releasedChildren: children });
        break;
      }
      // Naming what was released is the point of the granular form: "approved"
      // alone cannot say whether one child moved or the whole subtree did.
      console.log(
        line(
          issue,
          children.length > 0
            ? `  [released ${children.join(", ")}; still awaiting ${gate?.owner ?? "?"}]`
            : "  [gate approved]",
        ),
      );
      break;
    }

    case "request-changes": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, person: { type: "boolean" }, message: { type: "string", short: "m" } },
      });
      const ref = requireRef(positionals[0], "request-changes");
      const { store } = getStore(values);
      const by = await deciding(values);
      if (await printStageDecision(store, ref, "request_changes", values, by)) break;
      const issue = store.requestChanges(
        ref,
        { comment: values.message ?? "", person: by.person ?? undefined },
        by.actor,
      );
      const gate = store.gate(issue.id);
      if (values.json) {
        outJson({ ...issue, gate });
        break;
      }
      // Says the half that surprises people: the parent is pickable again, the
      // children are not.
      console.log(line(issue, "  [changes requested; children stay queued]"));
      break;
    }

    case "block": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common, owner: { type: "string" }, action: { type: "string" },
          hold: { type: "boolean" }, resolve: { type: "boolean" }, message: { type: "string", short: "m" },
        },
      });
      const ref = requireRef(positionals[0], "block");
      if (values.resolve) {
        if (values.hold || values.owner !== undefined || values.action !== undefined || !values.message?.trim()) {
          throw new StapleError("validation", "Use block <ref> --resolve -m TEXT to record the resolution alone.");
        }
        const issue = getStore(values).store.updateIssue(ref, { pickupHold: null, comment: values.message }, agentName());
        if (values.json) outJson(issue);
        else console.log(line(issue, "  [pickup hold resolved]"));
        break;
      }
      if (values.message !== undefined) throw new StapleError("validation", "Use -m only with --resolve.");
      // Both halves, every time: a block says who must act and what they must do, and a
      // re-run replaces the whole descriptor. Refused before anything is read or written.
      const missing = [
        values.owner?.trim() ? null : "--owner",
        values.action?.trim() ? null : "--action",
      ].filter((flag) => flag !== null);
      if (missing.length > 0) {
        throw new StapleError(
          "validation",
          `staple block needs a non-blank ${missing.join(" and ")}: staple block <ref> --owner O --action TEXT.`,
        );
      }
      const { store } = getStore(values);
      if (values.hold) {
        const pickupHold = { owner: values.owner!.trim(), action: values.action!.trim() };
        const issue = store.updateIssue(ref, { pickupHold }, agentName());
        if (values.json) outJson(issue);
        else console.log(line(issue, `  [on hold for ${pickupHold.owner}: ${pickupHold.action}]`));
        break;
      }
      assertHandoffStatus(store, ref, "blocked", agentName());
      const issue = await writeStatus(store, ref, { status: "blocked", unblockOwner: values.owner, unblockAction: values.action }, { actor: agentName() });
      if (values.json) {
        outJson(issue);
        break;
      }
      console.log(line(issue, `  [unblock: ${issue.unblockOwner} → ${issue.unblockAction}]`));
      break;
    }

    case "blocked-by": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, none: { type: "boolean" } },
      });
      const ref = requireRef(positionals[0], "blocked-by");
      const refs = blockedByVerbList(positionals[1], positionals.slice(2), values.none);
      const { store } = getStore(values);
      const issue = store.setBlockedBy(ref, refs, agentName());
      const blockers = store.unresolvedBlockersOf(issue.id);
      if (values.json) {
        outJson({ ...issue, unresolvedBlockers: blockers.map((b) => b.identifier) });
        break;
      }
      console.log(line(issue, blockers.length ? `  [waiting on ${blockers.map((b) => b.identifier).join(", ")}]` : "  [no unresolved blockers]"));
      break;
    }

    case "criteria": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common,
          agent: { type: "string" },
          set: { type: "string" },
          add: { type: "string", multiple: true },
          rm: { type: "string", multiple: true },
          clear: { type: "boolean" },
          mark: { type: "string", multiple: true },
          evidence: { type: "string", multiple: true },
          note: { type: "string", short: "m" },
        },
      });
      const ref = requireRef(positionals[0], "criteria");
      const marking = values.mark !== undefined;
      if (positionals.length > (marking ? 2 : 1)) {
        throw new StapleError("validation", `usage: ${CRITERIA_USAGE} (unexpected argument "${positionals[marking ? 2 : 1]}")`);
      }
      const edit = criteriaVerbEdit(values);
      if (!marking && (values.evidence !== undefined || values.note !== undefined)) {
        throw new StapleError("validation", `--evidence and --note go with a mark; usage: ${CRITERIA_USAGE}`);
      }
      const { store } = getStore(values);
      let marks: CriteriaCheck | null = null;
      if (marking) {
        if (edit !== null) throw new StapleError("validation", "Mark a criterion or edit the list, not both in one call: an edit renumbers it.");
        if (values.mark!.length > 1) throw new StapleError("validation", `One mark at a time; usage: ${CRITERIA_USAGE}`);
        const position = values.mark![0]!.trim();
        const verdict = positionals[1];
        if (!/^\d+$/.test(position) || verdict === undefined) {
          throw new StapleError("validation", `--mark takes the criterion's number and a verdict, as in --mark 2 met; usage: ${CRITERIA_USAGE}`);
        }
        marks = await markAnyCriterion(store, ref, Number(position), { verdict: verdict as CriterionVerdict, evidence: values.evidence ?? [], note: values.note ?? null }, agentName(values.agent));
      }
      if (edit === null) {
        // The list as it stands, numbered as --rm and --mark name it, with the marks once there are any.
        const issue = store.getIssue(ref);
        if (!marking) {
          // A milestone's marks weigh its checkpoints, as `milestone show` does.
          if (issue.kind === MILESTONE_KIND) await primeReviewContext(store);
          marks = criteriaMarks(store, issue);
        }
        if (values.json) {
          outJson({ identifier: issue.identifier, acceptanceCriteria: issue.acceptanceCriteria ?? [], ...(marks ? { criteriaMarks: marks } : {}) });
          break;
        }
        if (marks) for (const text of marksLines(marks)) console.log(text);
        else console.log(criteriaLines(issue.acceptanceCriteria ?? []).join("\n") || `${issue.identifier} has no acceptance criteria.`);
        break;
      }
      const { issue, criteriaChange } = store.updateIssueResult(ref, edit, agentName(values.agent));
      if (values.json) {
        outJson({ ...issue, criteriaChange });
        break;
      }
      const change = criteriaChange!;
      console.log(line(issue, change.changed ? `  criteria ${change.from.length} -> ${change.to.length}` : "  criteria unchanged"));
      for (const text of criteriaLines(change.to)) console.log(text);
      for (const mark of change.marks.kept.filter((kept) => kept.from !== kept.to)) {
        console.log(`  mark kept: "${mark.criterion}" (${mark.verdict}) moved ${mark.from} -> ${mark.to}`);
      }
      for (const mark of change.marks.reworded) {
        console.log(`  mark no longer stands: ${mark.position} was "${mark.criterion}" (${mark.verdict}), now reworded`);
      }
      for (const mark of change.marks.cleared) console.log(`  mark cleared: "${mark.criterion}" (${mark.verdict}, was ${mark.position})`);
      break;
    }

    case "move": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, agent: { type: "string" }, parent: { type: "string" }, none: { type: "boolean" } },
      });
      const ref = requireRef(positionals[0], "move");
      const usage = "usage: staple move <ref> --parent <ref> | staple move <ref> --none";
      if (positionals.length > 1) throw new StapleError("validation", `${usage} (unexpected argument "${positionals[1]}")`);
      if (values.none && values.parent !== undefined) throw new StapleError("validation", `--parent and --none cannot be used together; ${usage}`);
      const parent = values.none ? null : values.parent?.trim();
      if (parent === undefined || parent === "") throw new StapleError("validation", `staple move needs --parent <ref>, or --none for the top level; ${usage}`);
      const { store } = getStore(values);
      const { issue, parentChange } = store.updateIssueResult(ref, { parent }, agentName(values.agent));
      if (values.json) {
        outJson({ ...issue, parentChange });
        break;
      }
      const change = parentChange!;
      const said = (identifier: string | null) => identifier ?? "top level";
      console.log(line(issue, change.changed ? `  parent ${said(change.from)} -> ${said(change.to)}` : `  parent ${said(change.to)} (unchanged)`));
      const { flowChanged, flowChangedBelow = [], flowChangedBelowTotal = 0 } = issue;
      if (flowChanged || flowChangedBelowTotal) {
        const { changedLines } = await import("./commands/flow.js");
        if (flowChanged) console.log(`  ${changedWords(flowChanged)}`);
        for (const line of changedLines(flowChangedBelow, flowChangedBelowTotal)) console.log(`  ${line}`);
      }
      break;
    }

    case "void": {
      const { runVoidCommand } = await import("./commands/void.js");
      runVoidCommand(rest);
      break;
    }

    case "retract": {
      const { runRetractActorCommand } = await import("./commands/retract-actor.js");
      runRetractActorCommand(rest);
      break;
    }

    case "wait": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, timeout: { type: "string" }, interval: { type: "string" } },
      });
      const waitRef = requireRef(positionals[0], "wait");
      const intervalMs = positiveOption(values.interval, 500, "interval");
      const timeoutMs =
        values.timeout === undefined ? undefined : positiveOption(values.timeout, 0, "timeout") * 1000;
      const { store } = readWithRetry(() => getStore(values), intervalMs);
      /**
       * The issue, resolved once, and probed by its id from then on. Re-resolved each tick,
       * a sync from another process that renumbered it — another device claimed its number
       * first — turned `wait` into a wait on whichever issue took the number, and an agent
       * gated on its own blocked task was told it was ready (`identifier-moves.ts`).
       */
      const waitedFor = readWithRetry(() => store.getIssue(waitRef), intervalMs);
      const ref = waitedFor.id;
      const startedAt = Date.now();
      const deadline = timeoutMs === undefined ? undefined : startedAt + timeoutMs;
      /**
       * Readiness mirrors store.inbox() exactly, so `wait` and `inbox` can never
       * disagree: `blocked` is a human gate even with no blocker rows, and
       * finished work is trivially not-waiting rather than a hang.
       */
      const probe = () => {
        const issue = store.getIssue(ref);
        const gates = resolveGates(store, { ids: [issue.id], target: issue.identifier });
        const cross = holdingCrossBlockers(gates.crossBlockers.get(issue.identifier) ?? []);
        const unresolvedBlockers = [
          ...store.unresolvedBlockersOf(issue.id).map((b) => b.identifier),
          ...cross.map((b) => b.identifier),
        ];
        const finished = store.isResolvedStatus(issue.status);
        const contracts = issue.checkoutAgent ? [] : gates.contracts.get(issue.id) ?? [];
        /**
         * A gate is a human gate, so it counts here exactly as `blocked` does
         * (STA-143). Both halves matter: a PARKED parent is not ready — that is
         * the `gated` category, which `parked` covers alongside `blocked` — and
         * an issue QUEUED BEHIND someone else's gate is not ready either, which
         * no status can tell you because it is a fact about an ancestor.
         *
         * `wait` genuinely can return on these — a person approving is a commit
         * like any other, and the data_version tick wakes the loop — so this is
         * not "wait forever", it is "do not call a gate ready".
         */
        const category = store.categoryOf(issue.status);
        const parked = issue.pickupHold !== undefined || category === "blocked" || category === "gated";
        const queuedBy = store.queuedBy(issue.id);
        return {
          issue,
          unresolvedBlockers,
          queuedBy,
          reason: finished ? "finished" : "ready",
          contracts,
          external: cross.length > 0 || contracts.length > 0,
          ready: finished || (!parked && queuedBy === null && unresolvedBlockers.length === 0 && !contracts.length),
        };
      };
      // data_version only moves when another connection commits — an idle tick
      // costs one pragma instead of a lookup plus a relations join. Read it
      // BEFORE the initial probe: a commit landing between the two must look
      // like a version bump (re-probe), never like already-seen state — the
      // reverse order is a lost wakeup that hangs a ready `wait` forever.
      let lastVersion = tolerateLock(() => dataVersion(store.db)) ?? -1;
      let snapshot = readWithRetry(probe, intervalMs);
      let timedOut = false;
      while (!snapshot.ready) {
        if (deadline !== undefined && Date.now() >= deadline) {
          timedOut = true;
          break;
        }
        sleep(deadline === undefined ? intervalMs : Math.min(intervalMs, deadline - Date.now()));
        const version = tolerateLock(() => dataVersion(store.db));
        // An agreement or portable blocker can change without a local commit.
        if (version === undefined || (version === lastVersion && !snapshot.external)) continue;
        const next = tolerateLock(probe);
        if (next === undefined) continue;
        lastVersion = version;
        snapshot = next;
      }
      const waitedMs = Date.now() - startedAt;
      if (timedOut) {
        const blockers = snapshot.unresolvedBlockers;
        // Name the gate when there is one: "timed out waiting for STA-113" with
        // no further explanation is the least useful thing this can say when the
        // real answer is that a named human never answered.
        const hold = snapshot.issue.pickupHold;
        const holdWhy = hold ? `; on hold for ${hold.owner}: ${hold.action}` : "";
        const gateWhy = snapshot.queuedBy
          ? `; queued behind ${snapshot.queuedBy.identifier}, awaiting approval by ${snapshot.queuedBy.owner}`
          : "";
        const envelope = {
          code: "timeout",
          message: `Timed out after ${timeoutMs! / 1000}s waiting for ${snapshot.issue.identifier} (${snapshot.issue.status})${blockers.length ? `; unresolved blockers: ${blockers.join(", ")}` : ""}${gateWhy}${holdWhy}${snapshot.contracts.map(hold => " · " + hold.reason).join("")}`,
          detail: {
            identifier: snapshot.issue.identifier,
            status: snapshot.issue.status,
            unresolvedBlockers: blockers,
            ...(snapshot.contracts.length ? { contracts: snapshot.contracts } : {}),
            queuedBy: snapshot.queuedBy,
            ...(hold ? { pickupHold: hold } : {}),
            waitedMs,
            timeoutSeconds: timeoutMs! / 1000,
          },
          // Unlike the store's error codes, a timeout says nothing failed — the
          // budget ran out. Waiting again with a bigger one is the right move.
          retryable: true,
        };
        console.error(values.json ? JSON.stringify(envelope) : `error(${envelope.code}): ${envelope.message}`);
        process.exitCode = EXIT_CODES.timeout;
        break;
      }
      // Renumbered while it waited: said, in the answer, with the identifier it holds now.
      const moved =
        snapshot.issue.identifier !== waitedFor.identifier
          ? {
              from: waitedFor.identifier,
              to: snapshot.issue.identifier,
              message: `${waitedFor.identifier} was renumbered here while this waited; it is now ${snapshot.issue.identifier}.`,
            }
          : null;
      if (values.json) {
        outJson({ ...snapshot.issue, ready: true, reason: snapshot.reason, waitedMs, unresolvedBlockers: snapshot.unresolvedBlockers, queuedBy: snapshot.queuedBy, ...(moved ? { renumberedWhileWaiting: moved } : {}) });
        break;
      }
      console.log(line(snapshot.issue, `  [${snapshot.reason} after ${(waitedMs / 1000).toFixed(1)}s]`));
      if (moved) console.log(`note: ${moved.message}`);
      break;
    }

    case "verdict": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
        ...common, source: { type: "string" }, verdict: { type: "string" }, reason: { type: "string", short: "m" },
        person: { type: "boolean" },
      } });
      if (positionals[0] !== "withdraw" || !positionals[1] || positionals.length > 3 || !values.source || !values.verdict) {
        throw new StapleError("validation", "Use staple verdict withdraw <ref> --source <source> --verdict <id> --person [<name>].");
      }
      if (process.env.STAPLE_AGENT?.trim()) {
        throw new StapleError("forbidden", "Only a person can withdraw a verdict. Unset STAPLE_AGENT and omit --agent, or withdraw in the web UI.");
      }
      if (!values.person) throw new StapleError("forbidden", "Only a person can withdraw a verdict. Supply --person.");
      const explicitName = positionals[2];
      if (explicitName !== undefined && rest[rest.indexOf("--person") + 1] !== explicitName) {
        throw new StapleError("validation", "Put the name immediately after --person.");
      }
      const name = explicitName?.trim() ?? configuredHumanName();
      if (!name) throw new StapleError("validation", '--person needs your name. Supply --person <name> or run `staple config set humanName "Your Name"` first.');
      assertNotReservedActor(name);
      const result = await retractAction(getStore(values).store, "source_verdict", {
        consumer: positionals[1]!, source: values.source, supersedes: values.verdict, reason: values.reason,
      }, name, { via: "cli" }) as { status: string };
      if (values.json) outJson(result);
      else console.log(`${positionals[1]} · withdrawal ${result.status} for ${values.verdict}`);
      break;
    }

    case "verify": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
        ...common, source: { type: "string" }, expected: { type: "string" },
        evidence: { type: "string", multiple: true }, note: { type: "string" },
        "follow-up": { type: "boolean" }, title: { type: "string" },
        "not-affected": { type: "boolean" }, reason: { type: "string", short: "m" },
      } });
      if (!values.source || !positionals.length) throw new StapleError("validation", "Use staple verify <ref...> --source <producer>.");
      const { store } = getStore(values);
      if ((values["follow-up"] && values["not-affected"]) || (values.title !== undefined && !values["follow-up"])) {
        throw new StapleError("validation", "Choose one answer. --title is only for --follow-up.");
      }
      const selected = positionals.flatMap(ref => ref.split(","));
      const refs = selected.length === 1 ? selected[0]! : selected;
      const result = await answerRefs(store, refs, { source: values.source, expected: values.expected }, {
        kind: values["follow-up"] ? "follow_up" : values["not-affected"] ? "not_affected" : "verify", title: values.title, reason: values.reason, evidence: values.evidence, note: values.note,
      }, agentName());
      if (values.json) outJson(result);
      else if ("results" in result) {
        for (const item of result.results) {
          const detail = item.error?.message ?? item.issue?.identifier ?? result.revision.label;
          console.log(`${item.workspace}:${item.consumer} · ${item.status} · ${detail}`);
        }
      } else {
        const v = result.status === "already_decided" ? result.existing : result.verdict;
        const revision = v.tag ?? (v.number == null ? v.commit : "r" + v.number);
        const action = v.kind === "follow_up" ? "Follow-up " + ("issue" in result ? result.issue?.identifier : v.followUpIssueId) : v.kind === "verify" ? "Verified" : "Not affected";
        console.log(`${positionals[0]} · ${result.status} · ${action} at ${revision} by ${v.actor} at ${v.at}`);
      }
      break;
    }

    case "source":
    case "contract": {
      const { bumpSource, editSource, sourceView } = await import("./core/sources.js");
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
        ...common, name: { type: "string" }, kind: { type: "string" }, repo: { type: "string" },
        from: { type: "string" }, to: { type: "string" }, for: { type: "string", multiple: true }, all: { type: "boolean" },
        branch: { type: "string" }, prereleases: { type: "boolean" },
        path: { type: "string", multiple: true }, pattern: { type: "string" }, "next-release": { type: "string" },
        reason: { type: "string", short: "m" },
      } });
      const [action, ref] = positionals;
      if (command === "source" && action === "reconcile" && positionals.length === 1) {
        const result = await reconcileSourceReviewTasks(getStore(values).store, { actor: agentName() });
        if (values.json) outJson(result);
        else for (const [action, refs] of Object.entries(result)) console.log(`${action} ${refs.length} ${refs.join(", ")}`.trim());
        break;
      }
      if (command === "source" && action === "change" && ref && positionals.length === 2) {
        const change = await readSourceChange(getStore(values).store, { source: ref, from: values.from, to: values.to,
          forConsumers: values.for?.flatMap(ref => ref.split(",")), includeAll: values.all });
        if (change.files && !values.all) change.files = change.files.filter(file => file.inScope);
        if (values.json) outJson(change);
        else {
          console.log(`${change.source.name} · ${change.fromLabel ?? "?"} → ${change.toLabel ?? "?"}`);
          if (!change.files) console.log(`Change unavailable · ${change.state}`);
          else {
            console.log(`${change.matchedCount} of ${change.totalFiles} changed files match · ${change.commitCount} commits`);
            for (const file of change.files) console.log(`${file.path} · ${file.status} ${file.binary ? "binary" : "+" + file.added + " -" + file.removed}${file.inScope ? "" : " · outside scope"}`);
            if (change.truncated) console.log("File list truncated.");
          }
        }
        break;
      }
      if (values.from || values.to || values.for || values.all) throw new StapleError("validation", "Comparison options require source change.");
      const allowed = command === "source" ? ["set", "show", "bump"] : ["agree", "revoke"];
      if (!action || !allowed.includes(action) || !ref?.trim() || positionals.length !== 2) {
        throw new StapleError("validation", `Use staple ${command} ${allowed.join("|")} <ref>.`);
      }
      const fields = { name: values.name, kind: values.kind, repository: values.repo, paths: values.path,
        branch: values.branch, prereleases: values.prereleases, pattern: values.pattern, nextRelease: values["next-release"] };
      const definition = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      const supplied = Object.keys(definition).length > 0;
      if ((supplied && (action === "show" || action === "revoke" || action === "bump")) || (values.reason !== undefined && action !== "revoke" && action !== "bump")) {
        throw new StapleError("validation", "Source options apply to set and agree. Use -m for revoke or bump.");
      }
      const { store } = getStore(values);
      if (action === "bump") {
        const bump = bumpSource(store, ref, values.reason, agentName());
        if (values.json) outJson(bump);
        else console.log(`${bump.identifier} · r${bump.number} · ${bump.message}`);
        break;
      }
      const result = action === "show" ? sourceView(store, ref) : editSource(store, ref, {
        action, ...(supplied ? { definition } : {}), ...(action === "revoke" ? { reason: values.reason } : {}),
      }, agentName());
      const revision = action === "show" && result.source
        ? await (await import("./core/source-revisions.js")).readSourceRevision(store, ref) : null;
      if (values.json) outJson(revision ? { ...result, revision } : result);
      else {
        const source = result.source;
        console.log(`${result.identifier} · ${source?.definition.name ?? result.title} · ${result.state[0]!.toUpperCase() + result.state.slice(1).replaceAll("_", " ")}`);
        if (source) {
          const def = source.definition;
          console.log([def.kind, ...("repository" in def ? [def.repository, ...(def.kind === "paths" ? def.paths : [def.pattern, def.nextRelease])] : [])].filter(Boolean).join(" · "));
          if (revision) {
            console.log([revision.label, revision.message, revision.ref, revision.lastFetchAt && "as of last fetch " + revision.lastFetchAt].filter(Boolean).join(" · "));
            if (revision.draftCount) console.log(`${revision.draftCount} draft commits · newest ${revision.newestDraftAt}`);
            for (const warning of revision.warnings ?? []) console.log(warning);
            for (const item of revision.history ?? []) console.log(`r${item.number} · ${item.at} · ${item.message}`);
          }
          if (source.agreement) console.log(`Agreed by ${source.agreement.by} · ${source.agreement.at}`);
          if (source.revocation) console.log(`Revoked by ${source.revocation.by} · ${source.revocation.at} · ${source.revocation.reason}`);
        }
        console.log(`Used by ${result.usedBy.length}`);
        for (const item of result.usedBy) console.log(`  ${item.identifier}  ${item.title} · ${item.workspace} · ${item.status}`);
      }
      break;
    }
    case "relate":
    case "link": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
        ...common, watches: { type: "string", multiple: true }, "clear-watches": { type: "boolean" },
        questions: { type: "boolean" }, checkpoint: { type: "string" }, type: { type: "string" }, replace: { type: "string" }, check: { type: "boolean" }, remove: { type: "boolean" },
      } });
      const scopeOnly = command === "relate" && positionals[0] === "scope";
      if (scopeOnly || (command === "relate" && positionals[0] === "set")) positionals.shift();
      const scope = values["clear-watches"] ? null : values.watches?.flatMap(value => value.split(",").map(path => path.trim()));
      if ((values["clear-watches"] && values.watches) || (scopeOnly && (scope === undefined || values.type || values.replace || values.checkpoint))
          || (scope !== undefined && (values.remove || values.check || values.questions || scope?.some(path => !path)))) {
        throw new StapleError("validation", "Use --watches <paths> or --clear-watches when setting a relation or editing its scope.");
      }
      if (values.questions) {
        if (positionals.length || values.type !== undefined || values.replace !== undefined || values.checkpoint !== undefined || values.check || values.remove) {
          throw new StapleError("validation", "Use staple link --questions on its own.");
        }
        if (values.json) outJson(relationQuestions);
        else console.log(relationHelp + "\nUse --type <choice> and, for verified-with, --checkpoint <position-or-id>.");
        break;
      }
      const [blocker, blocked] = command === "relate" ? [positionals[1], positionals[0]] : positionals;
      if (!blocker?.trim() || !blocked?.trim() || positionals.length !== 2) {
        if (command === "relate") throw new StapleError("validation", "Use staple relate [scope] <consumer> <producer>.");
        throw new StapleError("validation", "staple link needs two issue references: staple link <blocker> <blocked>.");
      }
      if (command === "relate" || scope !== undefined || values.type !== undefined || values.replace !== undefined || values.checkpoint !== undefined || values.check || values.remove) {
        if ((!scopeOnly && !values.type) || (values.check && values.remove)) {
          throw new StapleError("validation", "Supply --type and choose at most one of --check and --remove.");
        }
        // A pinned database or workspace takes precedence over hub inference.
        // Verify the implicit consumer before opening a write-capable connection.
        const prefix = ticketPrefix(blocked);
        if (prefix && !values.db && !values.ws && !process.env.STAPLE_DB) {
          const path = withHub(stapleHome(), null, hub => {
            if (!hub.prepare("SELECT 1 FROM workspaces WHERE prefix = ?").get(prefix)) return null;
            const verified = readRegistered(hub, "prefix", prefix, (_, row) => row.path);
            if (!verified) throw new StapleError("not_found", `Cannot verify the workspace for ${blocked}. Specify --ws or --db.`);
            return verified;
          });
          if (path) values.db = path;
          else {
            // Let normal walk-up repair a missing registration only for the matching checkout.
            const local = findWorkspaceDb(process.cwd());
            if (!local || readWorkspaceIdentity(local).prefix !== prefix) {
              throw new StapleError("not_found", `No workspace for ${blocked}. Specify --ws or --db.`);
            }
          }
        }
        const { store } = getStore(values);
        const action = scopeOnly ? "scope" : values.check ? "check" : values.remove ? "remove" : "set";
        const link = store.relation(action, {
          producer: blocker, consumer: blocked, type: values.type, replace: values.replace, scope,
          checkpoint: values.checkpoint && /^\d+$/.test(values.checkpoint) ? Number(values.checkpoint) : values.checkpoint,
        }, agentName());
        if (values.json) outJson(link);
        else {
          const outcome = values.check ? `existing: ${link.existing ?? "none"}` : values.remove ? "removed" : link.changed ? "saved" : "unchanged";
          console.log(`${link.producer} → ${link.consumer} · ${link.type} · ${outcome}`);
        }
        break;
      }
      // Each end is a write through a number (`Hub.validateCrossLink`), acknowledged like any other.
      if (values["ack-renumber"] === true) acknowledgeRenumbers();
      const hub = Hub.open();
      try {
        const link = hub.addCrossLink(blocker, blocked);
        if (values.json) {
          outJson(link);
          break;
        }
        console.log(`${link.blockerWs}/${link.blockerIdentifier} blocks ${link.blockedWs}/${link.blockedIdentifier}`);
      } finally {
        hub.close();
      }
      break;
    }

    case "comment": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ...common, author: { type: "string" }, reason: { type: "string" }, person: { type: "boolean" } },
      });
      const [rawRef, ...body] = positionals;
      if (rawRef === "retract" || rawRef === "restore") {
        const { runCommentRetraction } = await import("./commands/comment-retraction.js");
        runCommentRetraction(rawRef, body, values, agentName(values.author), () => getStore(values).store);
        break;
      }
      if (values.reason !== undefined || values.person) {
        throw new StapleError("validation", "--reason and --person go with staple comment retract or staple comment restore.");
      }
      const ref = requireRef(rawRef, "comment");
      const { store } = getStore(values);
      const comment = store.addComment(ref, body.join(" "), agentName(values.author), "user");
      attachHolderSession(store, ref, agentName(values.author));
      const nudge = worklogNudge(store, ref, comment.author);
      if (values.json) {
        outJson({ ...comment, ...nudge });
        break;
      }
      console.log("commented.");
      printWorklogNudge(nudge);
      break;
    }

    case "tree": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ...common, voided: { type: "boolean" } } });
      const { store } = getStore(values);
      const tree = store.tree(positionals[0], { voided: values.voided });
      if (values.json) {
        outJson(tree);
        break;
      }
      const flat = (nodes: ReturnType<WorkspaceStore["tree"]>): Issue[] => nodes.flatMap((node) => [node.issue, ...flat(node.children as never)]);
      const cues = voidedCues(store, flat(tree));
      const print = (nodes: ReturnType<WorkspaceStore["tree"]>, indent: string) => {
        for (const node of nodes) {
          console.log(`${indent}${kindLine(node.issue, cues.get(node.issue.id) ?? "")}`);
          print(node.children as never, `${indent}  `);
        }
      };
      print(tree, "");
      if (values.voided && cues.size === 0) console.log("(nothing is voided)");
      break;
    }

    case "board": {
      const { values } = parseArgs({ args: rest, options: { ...common, voided: { type: "boolean" } } });
      const { store } = getStore(values);
      const issues = store.listIssues({ includeResolved: true, voided: values.voided });
      // Columns are the CONFIGURED statuses in configured order (STA-140). For a
      // default workspace that is the ISSUE_STATUSES order this used to hardcode.
      const columns = store.getStatuses();
      if (values.json) {
        // Full columns: the 15-row cap below is a terminal concern, not a data one.
        outJson(
          Object.fromEntries(
            columns.map(({ id }) => [id, issues.filter((i) => i.status === id)]),
          ),
        );
        break;
      }
      const cues = voidedCues(store, issues);
      if (values.voided && issues.length === 0) console.log("(nothing is voided)");
      for (const { id: status, category } of columns) {
        const column = issues.filter((i) => i.status === status);
        if (column.length === 0 && values.voided) continue;
        // An empty RESOLVED column is noise on a terminal board; every other
        // empty column is information ("nothing is in review").
        if (column.length === 0 && (category === "done" || category === "cancelled")) continue;
        console.log(`\n${statusGlyph(status)} ${status.toUpperCase()} (${column.length})`);
        for (const issue of column.slice(0, 15)) {
          console.log(`   ${issue.identifier.padEnd(9)} ${issue.title}${issue.assignee ? ` @${issue.assignee}` : ""}${cues.get(issue.id) ?? ""}`);
        }
        if (column.length > 15) console.log(`   … ${column.length - 15} more`);
      }
      break;
    }

    case "inbox": {
      const { values } = parseArgs({
        args: rest,
        options: { ...common, assignee: { type: "string" }, hub: { type: "boolean" }, mine: { type: "boolean" }, voided: { type: "boolean" } },
      });
      if (values.hub && values.voided) {
        throw new StapleError("validation", "--voided reads one workspace; it does not combine with --hub.");
      }
      if (values.hub && values.mine) {
        throw new StapleError("validation", "--mine reads one workspace's member list; it does not combine with --hub.");
      }
      if (values.hub) {
        const hub = Hub.open();
        try {
          const unified = hub.unifiedIssues(values.assignee ? { assignee: values.assignee } : {});
          if (values.json) {
            outJson(unified);
            break;
          }
          for (const { workspace, issue } of unified) {
            console.log(`${workspace.padEnd(12)} ${line(issue as Issue)}`);
          }
          if (unified.length === 0) console.log("(nothing open anywhere)");
        } finally {
          hub.close();
        }
        break;
      }
      const { store } = getStore(values);
      const mineLens = values.mine === true ? requireMineLens(store.members()) : null;
      // Nothing voided is ever ready, queued or blocked: this is what would have been in here.
      if (values.voided) {
        const listed = store.listIssues({ voided: true, assignee: values.assignee });
        const issues = mineLens ? splitMine(mineLens, listed).mine : listed;
        if (values.json) {
          outJson({ voided: issues });
          break;
        }
        const cues = voidedCues(store, issues);
        console.log("VOIDED (nobody works on these):");
        for (const issue of issues) console.log(`  ${line(issue, cues.get(issue.id) ?? "")}`);
        if (issues.length === 0) console.log("  (nothing is voided)");
        break;
      }
      const full = store.inbox(values.assignee);
      // `--mine` partitions each bucket the same way; the counts of what it left out are
      // said once, after the list, so nobody mistakes a filtered inbox for an empty one.
      const hiddenByName = new Map<string, number>();
      const keepMine = <T extends Issue>(bucket: T[]): T[] => {
        if (!mineLens) return bucket;
        const { mine, hidden } = splitMine(mineLens, bucket);
        for (const { name, count } of hidden) hiddenByName.set(name, (hiddenByName.get(name) ?? 0) + count);
        return mine;
      };
      const inbox = { ...full, ready: keepMine(full.ready), queued: keepMine(full.queued), blocked: keepMine(full.blocked) };
      if (values.json) {
        outJson(inbox);
        break;
      }
      const sharedInbox = sharedLineOf(store);
      if (sharedInbox !== null) console.log(sharedInbox);
      console.log("READY (pickup order):");
      for (const issue of inbox.ready) console.log(`  ${line(issue)}`);
      if (inbox.ready.length === 0) console.log("  (nothing ready)");
      /**
       * QUEUED sits between READY and BLOCKED because that is the order an agent
       * reads them in: take something, or find out a person is holding the rest,
       * or find out other work is. Printed only when non-empty, so a workspace
       * with no gates renders exactly as it always did.
       */
      if (inbox.queued.length) {
        console.log("QUEUED (waiting on a human — checkout is refused):");
        /**
         * Gate holders first, then the work behind them — a PRESENTATION choice,
         * made here and not in the store.
         *
         * `store.inbox()` returns this bucket in the ordinary pickup rank, where
         * `awaiting_approval` sorts after `backlog` and the parked parent
         * therefore lands underneath its own queue. That reads backwards: the
         * gate is the only row in the section a human can do anything about, and
         * burying it under the three tickets it is holding hides the one line
         * that says who to go and ask.
         *
         * The store's order is left alone because it is a contract MCP and the
         * web UI both consume; this is the terminal's business.
         */
        const orderedQueue = [
          ...inbox.queued.filter((i) => !i.queuedBy),
          ...inbox.queued.filter((i) => i.queuedBy),
        ];
        for (const issue of orderedQueue) {
          // The parked parent says who it is waiting on; the children say who
          // and behind what. Neither is ever "? must act".
          const why = issue.queuedBy
            ? `awaiting ${issue.queuedBy.owner} on ${issue.queuedBy.identifier}`
            : `awaiting ${issue.gate?.owner ?? "?"}`;
          console.log(`  ${line(issue, `  [${why}]`)}`);
        }
      }
      if (inbox.blocked.length) {
        console.log("BLOCKED:");
        // A parent blocked BY ITS CHILDREN (STA-98) has no descriptor of its own
        // — the fact lives on the child — so it borrows theirs rather than
        // printing "? must act". One batched lookup for the whole list.
        const blockingChildren = store.blockingChildrenOf(inbox.blocked.map((i) => i.id));
        for (const issue of inbox.blocked) {
          const borrowed =
            store.categoryOf(issue.status) === "blocked" && !issue.unblockOwner && !issue.unblockAction
              ? (blockingChildren.get(issue.id) ?? [])
                  .map((c) => `waiting on ${c.unblockOwner ?? "?"}${c.unblockAction ? `: ${c.unblockAction}` : ""}`)
                  .join(" · ")
              : "";
          const why = issue.pickupHold
            ? `on hold for ${issue.pickupHold.owner}: ${issue.pickupHold.action}`
            : issue.unresolvedBlockers.length > 0
              ? `waiting on ${issue.unresolvedBlockers.join(", ")}`
              : issue.contractHolds?.join(" · ") || borrowed || `${issue.unblockOwner ?? "?"} must ${issue.unblockAction ?? "act"}`;
          console.log(`  ${line(issue, `  [${why}]`)}`);
        }
      }
      for (const [name, count] of hiddenByName) console.log(`${count} assigned to ${name} not shown`);
      break;
    }

    /**
     * ------------------------------------------------------- vocabulary (O7a)
     *
     * `staple statuses …` and `staple kinds …` are the CLI half of STA-140.
     * Both take the same verbs and both print the FULL list after a write, so a
     * reorder or a rename shows you the state you just created rather than an
     * "ok" you have to verify with a second command.
     */
    case "statuses":
    case "kinds": {
      const isStatus = command === "statuses";
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common,
          label: { type: "string" },
          category: { type: "string" },
          after: { type: "string" },
          "migrate-to": { type: "string" },
        },
      });
      const { store } = getStore(values);
      const sub = positionals[0] ?? "ls";
      const target = positionals[1];
      const show = () => {
        if (isStatus) {
          const rows = store.getStatuses();
          if (values.json) return outJson(rows);
          for (const row of rows) {
            console.log(
              `${statusGlyph(row.id)} ${row.id.padEnd(20)} ${row.category.padEnd(10)} ${row.label}${row.isBuiltin ? "" : "  (custom)"}`,
            );
          }
        } else {
          // Each row carries its resolved appearance (R5a, STA-181); the human
          // list leads with the terminal fallback, the way statuses lead with
          // their glyph, so a custom mark is visible here without a browser.
          const rows = store.getKindsWithAppearance();
          if (values.json) return outJson(rows);
          for (const row of rows) {
            console.log(
              `${row.appearance.fallback} ${row.id.padEnd(20)} ${row.label}${row.isBuiltin ? "" : "  (custom)"}`,
            );
          }
        }
      };
      const need = (what: string): string => {
        if (!target) throw new StapleError("validation", `staple ${command} ${sub} needs ${what}`);
        return target;
      };
      const actor = agentName();
      switch (sub) {
        case "ls":
          show();
          break;
        case "add":
          if (isStatus) {
            if (!values.category) {
              throw new StapleError(
                "validation",
                "--category is required: every status inherits its behaviour from one. " +
                  `Valid: ${STATUS_CATEGORIES.join(", ")}`,
              );
            }
            store.addStatus(
              { id: need("an id"), label: values.label, category: values.category, after: values.after },
              actor,
            );
          } else {
            store.addKind({ id: need("an id"), label: values.label, after: values.after }, actor);
          }
          show();
          break;
        case "rename": {
          const label = values.label ?? positionals[2];
          if (!label) {
            throw new StapleError("validation", `staple ${command} rename <id> --label "New Label"`);
          }
          if (isStatus) store.renameStatus(need("an id"), label, actor);
          else store.renameKind(need("an id"), label, actor);
          show();
          break;
        }
        case "recategorize": {
          if (!isStatus) throw new StapleError("validation", "Kinds have no category — only statuses do.");
          const category = values.category ?? positionals[2];
          if (!category) {
            throw new StapleError("validation", `staple statuses recategorize <id> --category <${STATUS_CATEGORIES.join("|")}>`);
          }
          store.recategorizeStatus(need("an id"), category, actor);
          show();
          break;
        }
        case "reorder": {
          // Comma-separated, like `--blocked-by` and `--criteria`: one shell word
          // per LIST, so the order survives a copy-paste out of `ls`.
          const ids = need("a comma-separated order").split(",").map((s) => s.trim()).filter(Boolean);
          if (isStatus) store.reorderStatuses(ids, actor);
          else store.reorderKinds(ids, actor);
          show();
          break;
        }
        case "rm": {
          const id = need("an id");
          const result = isStatus
            ? store.removeStatus(id, { migrateTo: values["migrate-to"] }, actor)
            : store.removeKind(id, { migrateTo: values["migrate-to"] }, actor);
          if (!values.json && result.migrated > 0) {
            console.log(`moved ${result.migrated} issue(s) to ${values["migrate-to"]}`);
          }
          show();
          break;
        }
        default:
          throw new StapleError(
            "validation",
            `Unknown subcommand "${sub}". Use: ls, add, rename, ${isStatus ? "recategorize, " : ""}reorder, rm`,
          );
      }
      break;
    }

    case "plugins": return (await import("./commands/plugins.js")).runPluginsCommand(rest);

    case "integrations": {
      const { runIntegrationsCommand } = await import("./commands/integrations.js");
      return runIntegrationsCommand(rest);
    }

    case "branch": {
      const { runBranchCommand, branchText, integrationsOf } = await import("./commands/branch.js");
      if (asksForHelp(rest)) return runBranchCommand(rest);
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
        ...common, base: { type: "string" }, clear: { type: "boolean" }, discover: { type: "boolean" },
      } });
      const [ref, name, ...extra] = positionals;
      // Reads and usage errors stay with the branch command. Retain the complete
      // write result here, including advisory fields that are absent on reads.
      if (!ref || extra.length || (values.clear ? name !== undefined || values.base !== undefined : name === undefined)) {
        return runBranchCommand(rest);
      }
      const { store } = getStore(values);
      const result = setTicketBranch(store, ref, { branch: values.clear ? null : name!, base: values.base }, agentName());
      let discovery = null;
      if (values.discover) {
        const { linked, refreshed, failures, note } = await integrationsOf(store).discover({ ref, actor: agentName() });
        discovery = { linked, refreshed, failures, note };
      }
      const issue = store.getIssue(ref);
      const answer = { ref: issue.identifier, ...result, pullRequests: store.externalLinks().pullRequests().get(issue.id) ?? [], discovery };
      if (values.json) outJson(answer);
      else {
        console.log(branchText(answer, store.categoryOf(issue.status)));
        printOverlapFeedback(result);
      }
      break;
    }

    case "checkpoint": {
      const { runCheckpointCommand } = await import("./commands/checkpoint.js");
      await runCheckpointCommand(rest);
      return progressAdvisory(rest);
    }

    case "file": {
      const { runFileCommand } = await import("./commands/file.js");
      runFileCommand(rest);
      break;
    }

    case "doc": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          ...common,
          put: { type: "string" },
          base: { type: "string" },
          summary: { type: "string" },
          revisions: { type: "boolean" },
          instructions: { type: "boolean" },
          "no-instructions": { type: "boolean" },
          revert: { type: "string" },
          retract: { type: "boolean" },
          restore: { type: "boolean" },
          reason: { type: "string" },
          person: { type: "boolean" },
        },
      });
      const ref = requireRef(positionals[0], "doc");
      const key = positionals[1];
      if (!key?.trim()) throw new StapleError("validation", "staple doc needs a document key: staple doc <ref> <key>.");
      const { store } = getStore(values);
      if (values.instructions === true && values["no-instructions"] === true) {
        throw new StapleError("validation", "Pass --instructions or --no-instructions, not both.");
      }
      if ((values.instructions === true || values["no-instructions"] === true) && values.put === undefined) {
        throw new StapleError("validation", "--instructions and --no-instructions set the flag on a new revision: pass them with --put <file|->.");
      }
      const takesBack = [values.revert !== undefined && "--revert", values.retract && "--retract", values.restore && "--restore"].filter((flag) => typeof flag === "string");
      if (takesBack.length === 0 && (values.reason !== undefined || values.person)) {
        throw new StapleError("validation", "--reason and --person go with --revert N, --retract or --restore.");
      }
      if (takesBack.length > 0) {
        if (takesBack.length > 1 || values.put !== undefined || values.revisions) {
          throw new StapleError("validation", "Pass one of --put, --revisions, --revert, --retract and --restore.");
        }
        takeBackDocument(store, ref, key, values);
        break;
      }
      if (values.revisions) {
        if (values.json) {
          outJson(store.listDocumentRevisions(ref, key));
          break;
        }
        for (const rev of store.listDocumentRevisions(ref, key)) {
          console.log(`r${rev.revision}  ${rev.createdAt.slice(0, 16)}  ${rev.author ?? "?"}  ${rev.retracted ? "[retracted] " : ""}${rev.changeSummary ?? ""}`);
        }
        break;
      }
      if (values.put !== undefined) {
        const body =
          values.put === "-" ? readStdinToEnd() : readInputFile(values.put, "--put", "utf8");
        const result = store.putDocument(ref, key, body, {
          baseRevision: values.base ? Number(values.base) : undefined,
          changeSummary: values.summary,
          author: agentName(),
          instructions: values.instructions === true ? true : values["no-instructions"] === true ? false : undefined,
        });
        const nudge = worklogNudge(store, ref, agentName());
        if (values.json) {
          outJson({ ...result, ...nudge });
          break;
        }
        console.log(`${key} @ revision ${result.revision}${result.instructions ? " (instructions)" : ""}`);
        printWorklogNudge(nudge);
        break;
      }
      const doc = store.getDocument(ref, key);
      if (values.json) {
        outJson(doc);
        break;
      }
      console.log(`# ${doc.key} @ r${doc.revision} (${doc.createdAt.slice(0, 16)})${doc.instructions ? " · instructions" : ""}\n`);
      console.log(doc.body);
      break;
    }

    case "instructions": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ...common, run: { type: "string" } } });
      if (!positionals[0]) throw new StapleError("validation", "Usage: staple instructions <ref> [--run <id>] [--json]");
      const { store } = getStore(values);
      const list = store.instructions(positionals[0], { runId: instructionRunId(store, positionals[0], values.run) });
      if (values.json) {
        outJson({ instructions: list });
        break;
      }
      if (list.length === 0) {
        console.log(`No instructions apply to ${store.getIssue(positionals[0]).identifier}.`);
        break;
      }
      console.log(renderInstructions(list));
      break;
    }

    case "events": {
      const { values } = parseArgs({
        args: rest,
        options: {
          ...common,
          since: { type: "string" },
          follow: { type: "boolean" },
          interval: { type: "string" },
          exec: { type: "string" },
          max: { type: "string" },
        },
      });
      if (values.follow) {
        const intervalMs = positiveOption(values.interval, 500, "interval");
        const max = values.max === undefined ? Infinity : positiveOption(values.max, 0, "max");
        const since = values.since === undefined ? undefined : Number(values.since);
        if (since !== undefined && (!Number.isInteger(since) || since < 0)) {
          throw new StapleError("validation", `--since must be a non-negative integer, got "${values.since}"`);
        }
        // A follower exists to be piped (`| head`, `| jq`); when the consumer
        // closes the pipe, stop quietly instead of dumping an EPIPE stack.
        process.stdout.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "EPIPE") throw error;
          process.exit(0);
        });
        const { store } = readWithRetry(() => getStore(values), intervalMs);
        // Default cursor is the head of the log: a follower reports the future,
        // not the history. --since resumes from a supervisor's checkpoint.
        let cursor = since ?? readWithRetry(() => latestSeq(store), intervalMs);
        let emitted = 0;
        let lastVersion = -1;
        for (;;) {
          const batch =
            tolerateLock(() => {
              // data_version only moves when another connection commits, so an
              // idle tick costs one pragma instead of a scan. Advance the marker
              // only once the drain behind it has actually landed.
              const version = dataVersion(store.db);
              if (version === lastVersion) return [];
              const page = store.listEvents(cursor, EVENT_PAGE);
              if (page.length < EVENT_PAGE) lastVersion = version;
              return page;
            }) ?? [];
          for (const event of batch) {
            cursor = event.seq;
            if (values.json) outJson(event);
            else console.log(formatEvent(event));
            if (values.exec) {
              const signal = await dispatchEvent(values.exec, event, Boolean(values.json));
              if (signal) {
                // Restore normal signal termination for both the standalone CLI
                // and the in-process launcher, even on the final --max event.
                process.kill(process.pid, signal);
                return;
              }
            }
            emitted += 1;
            if (emitted >= max) break;
          }
          if (batch.length) await yieldToLoop();
          if (emitted >= max) break;
          if (batch.length === EVENT_PAGE) continue;
          // Yield so the in-process launcher can handle signals and stdout can
          // report EPIPE. Node turns timer delays above 2^31 - 1 into 1 ms.
          const maxDelay = 2_147_483_647;
          for (let remaining = intervalMs; remaining > 0; remaining -= maxDelay) {
            await delay(Math.min(remaining, maxDelay));
          }
        }
        break;
      }
      const { store } = getStore(values);
      const eventList = store.listEvents(values.since ? Number(values.since) : 0);
      if (values.json) {
        // NDJSON: one event per line, streamable, no wrapping array.
        for (const event of eventList) outJson(event);
        break;
      }
      for (const event of eventList) {
        console.log(formatEvent(event));
      }
      break;
    }

    case "hub": {
      /**
       * `hub` still does not call parseArgs, and that is on purpose here.
       *
       * The tolerant split is a quirk pinned by characterize-cli-surface.test.ts
       * ("`hub` swallows unknown flags"); unifying the flag surface is somebody
       * else's ticket. What matters for the write verbs STA-249 adds is which
       * way the tolerance fails, and it fails safe in both directions: a
       * mistyped `--yess` leaves prune in its preview mode, and a mistyped
       * `--with-linkz` leaves the cross-link cascade off. Every typo does LESS,
       * never more.
       */
      const words = rest.filter((arg) => !arg.startsWith("--"));
      const flag = (name: string): boolean => rest.includes(`--${name}`);
      const sub = words[0] ?? "ls";

      /**
       * `registry` is handled BEFORE the tolerant split above reaches it, and it
       * does not inherit the flag tolerance.
       *
       * The quirk documented above fails safe for the local verbs because every
       * typo there does LESS — a mistyped `--yes` leaves prune previewing. That
       * argument does not transfer to a command group that publishes to a service:
       * a swallowed `--disable` would leave publishing ON, and a swallowed
       * `--apply` is the only thing standing between a preview and a write. So
       * `hub registry` parses its own arguments strictly, and an unknown flag is a
       * refusal rather than a silent no-op.
       *
       * Handed the raw `rest` rather than `words`, because it needs its flags.
       */
      if (sub === "registry") {
        /**
         * Everything after the FIRST positional word, flags included, wherever they sat.
         *
         * `rest.slice(rest.indexOf("registry") + 1)` dropped any flag written to the LEFT
         * of `registry` — so `staple hub --disable registry publish` silently lost
         * `--disable` and attempted a publish instead of withdrawing a consent. That is
         * failing UNSAFE, in exactly the case the comment above cites for parsing
         * strictly. Splitting on the word's position in the original argv keeps every flag.
         */
        const at = rest.indexOf("registry");
        const { runHubRegistryCommand } = await import("./commands/hub-registry.js");
        runHubRegistryCommand([...rest.slice(0, at), ...rest.slice(at + 1)]);
        break;
      }

      const hub = Hub.open();
      try {
        if (sub === "ls") {
          if (jsonMode) {
            outJson(hub.list());
            break;
          }
          for (const ws of hub.list()) {
            console.log(
              `${ws.prefix.padEnd(6)} ${ws.slug.padEnd(20)} ${ws.kind.padEnd(7)} ${ws.available ? "available" : "MISSING"}  ${ws.path}`,
            );
          }
        } else if (sub === "links") {
          if (jsonMode) {
            outJson(hub.shownCrossLinks());
            break;
          }
          for (const link of hub.shownCrossLinks()) {
            console.log(`${link.blockerIdentifier} blocks ${link.blockedIdentifier}  (${link.blockerWs} → ${link.blockedWs})`);
          }
        } else if (sub === "events") {
          if (jsonMode) {
            for (const event of hub.listHubEvents()) outJson(event);
            break;
          }
          for (const event of hub.listHubEvents()) {
            console.log(`${String(event.seq).padStart(4)}  ${event.createdAt.slice(0, 19)}  ${event.kind}  ${JSON.stringify(event.payload)}`);
          }
        } else if (sub === "unregister") {
          const target = words[1];
          if (!target) {
            throw new StapleError(
              "validation",
              "usage: staple hub unregister <slug|prefix> [--with-links]",
            );
          }
          const result = hub.unregister(target, { withLinks: flag("with-links") });
          if (jsonMode) {
            outJson(result);
            break;
          }
          const ws = result.workspace;
          console.log(`Unregistered ${ws.prefix} ${ws.slug} (${ws.path})`);
          for (const link of result.removedCrossLinks) {
            console.log(`  removed cross-link ${link.blockerIdentifier} blocks ${link.blockedIdentifier}`);
          }
          console.log(`Prefix ${result.prefixReleased} is free again. The workspace database was not touched.`);
          if (ws.available) {
            // Honesty about the one thing that surprises people: the hub is
            // DERIVED state, so a workspace that is still on disk re-registers
            // itself from the prefix stamped in its own database the next time
            // anyone runs a command inside it.
            console.log("Its file is still on disk, so a staple command run in that workspace will register it again.");
          }
        } else if (sub === "prune") {
          const apply = flag("yes");
          const withLinks = flag("with-links");
          const result = hub.prune({ apply, withLinks });
          if (jsonMode) {
            outJson(result);
            break;
          }
          if (result.removed.length === 0 && result.skipped.length === 0) {
            console.log("Nothing to prune — every registered workspace is present on this machine.");
            break;
          }
          for (const entry of result.removed.map((r) => r.workspace)) {
            console.log(
              `${apply ? "removed     " : "would remove"} ${entry.prefix.padEnd(6)} ${entry.slug.padEnd(20)} ${entry.path}`,
            );
          }
          for (const skip of result.skipped) {
            console.log(
              `kept        ${skip.entry.prefix.padEnd(6)} ${skip.entry.slug.padEnd(20)} ${skip.entry.path}`,
            );
            for (const link of skip.crossLinks) {
              console.log(`  cross-link ${link.blockerIdentifier} blocks ${link.blockedIdentifier}`);
            }
            console.log("  named by cross-workspace links; re-run with --with-links to remove them too");
          }
          if (!apply) {
            // The `discover` contract: a preview writes nothing, exits 0, and
            // hands back the exact command that would perform it.
            console.log("");
            console.log(`${result.removed.length} row(s) can be pruned. Nothing has been written.`);
            console.log(`  staple hub prune --yes${withLinks ? " --with-links" : ""}`);
          }
        } else if (sub === "unlink") {
          const blocker = words[1];
          const blocked = words[2];
          if (!blocker || !blocked) {
            throw new StapleError(
              "validation",
              "usage: staple hub unlink <blocker-identifier> <blocked-identifier>",
            );
          }
          const removed = hub.removeCrossLink(blocker, blocked);
          if (!removed) {
            throw new StapleError(
              "not_found",
              `No cross-workspace link where ${blocker.toUpperCase()} blocks ${blocked.toUpperCase()}. ` +
                "Run `staple hub links` to see the ones that exist.",
            );
          }
          if (jsonMode) {
            outJson(removed);
            break;
          }
          console.log(
            `Removed cross-link ${removed.blockerIdentifier} blocks ${removed.blockedIdentifier}  (${removed.blockerWs} → ${removed.blockedWs})`,
          );
        } else {
          /**
           * THROWN, not printed (STA-283).
           *
           * This was `console.log(usage)` with no exit code, so `staple hub prun --yes`
           * refused and still exited 0 — meaning `staple hub prun --yes && next-step` ran
           * the next step, and a `--json` caller got a bare usage line on stdout where an
           * error envelope belonged. Every sibling group in this switch throws a
           * `validation` StapleError here; this was the one that did not.
           *
           * Inside the existing `try { … } finally { hub.close() }`, so the handle still
           * closes on the refusal.
           */
          throw new StapleError(
            "validation",
            `Unknown hub subcommand "${sub}". ` +
              "usage: staple hub [ls|links|events|unregister|prune|unlink|registry]",
          );
        }
      } finally {
        hub.close();
      }
      break;
    }

    case "open":
    case "ui": {
      // One implementation, two spellings. The plan keeps `ui` as "a
      // compatibility alias for `open` … for at least one minor release", and an
      // alias that is a second code path is how the two stop agreeing.
      const { runOpenCommand } = await import("./commands/open.js");
      await runOpenCommand(rest, { token: persistentUiToken() });
      break;
    }

    case "config": {
      await runConfigCommand(rest);
      break;
    }

    case "install": {
      const { runInstallCommand } = await import("./install/index.js");
      runInstallCommand(rest);
      break;
    }

    /** `staple skill` — the bundled agent skill in this computer's harnesses (src/commands/skill.ts). */
    case "skill": {
      const { runSkillCommand } = await import("./commands/skill.js");
      runSkillCommand(rest);
      break;
    }

    case "doctor": {
      const { runDoctorCommand } = await import("./commands/doctor.js");
      runDoctorCommand(rest);
      break;
    }

    case "add": {
      const { runAddCommand } = await import("./commands/add.js");
      runAddCommand(rest);
      break;
    }

    case "discover": {
      const { runDiscoverCommand } = await import("./commands/discover.js");
      runDiscoverCommand(rest);
      break;
    }

    case "milestone": {
      const { runMilestoneCommand } = await import("./commands/milestone.js");
      await runMilestoneCommand(rest);
      break;
    }

    /** The plan layer: ideas and horizons above the tracker (src/commands/plan.ts). */
    case "plan": {
      const { runPlanCommand } = await import("./commands/plan.js");
      runPlanCommand(rest);
      break;
    }
    case "idea": {
      const { runIdeaCommand } = await import("./commands/plan.js");
      runIdeaCommand(rest);
      break;
    }
    case "horizon": {
      const { runHorizonCommand } = await import("./commands/plan.js");
      runHorizonCommand(rest);
      break;
    }

    case "overlaps": {
      const { values } = parseArgs({ args: rest, options: common });
      const { store } = getStore(values);
      const scan = listWorkspaceOverlaps(store);
      if (values.json) outJson(scan);
      else {
        console.log("Overlaps · " + scan.policy);
        for (const { issue, other, files } of scan.overlaps) console.log(issue.identifier + " and " + other.identifier + " · " + files.join(", "));
        for (const branch of scan.uncheckedBranches) console.log("Unchecked " + branch.identifier + " · " + branch.branch + " is not on this computer.");
        const names = store.issuesById(scan.decisions.map(d => d.issueId));
        for (const d of scan.decisions) {
          const target = names.get(d.issueId)?.identifier ?? d.issueId;
          console.log(d.decision + " " + target + " with " + d.otherIdentifier + " · " + d.files.join(", ") + " · " + d.actor);
        }
      }
      break;
    }
    case "overlap": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
        ...common, person: { type: "boolean" }, with: { type: "string" }, files: { type: "string", multiple: true },
      } });
      const [decision, ref] = positionals;
      if ((decision !== "defer" && decision !== "proceed") || !ref || positionals.length !== 2 || !values.with || !values.files) {
        throw new StapleError("validation", "usage: staple overlap defer|proceed <ref> --with <otherRef> --files p1,p2 --person");
      }
      const { store } = getStore(values);
      const result = store.decideOverlap(ref, values.with, pathList(values.files)!, decision,
        configuredHumanName() ?? agentName(), values.person ? { via: "cli" } : undefined);
      if (values.json) outJson(result);
      else console.log("Overlap · " + result.decision + " " + ref + " with " + result.otherIdentifier + " · " + result.files.join(", "));
      break;
    }
    /**
     * `staple queue` — R2c (STA-168). One dispatcher token over the plan and the
     * resolver; every mutation goes through the same `QueueStore.mutate` MCP and
     * HTTP call, so the three surfaces cannot drift.
     */
    case "next":
    case "queue": {
      const { runQueueCommand } = await import("./commands/queue.js");
      const args = command === "next" ? ["next", ...rest] : rest;
      if (args[0] !== "next" || jsonMode || asksForHelp(args)) {
        if (["next", "ls"].includes(args[0] ?? "") && !asksForHelp(args)) await primeCommandReviews(args);
        return runQueueCommand(args);
      }
      const { values } = parseArgs({ args: args.slice(1), options: {
        ...common, actor: { type: "string" }, scope: { type: "string" }, "any-assignee": { type: "boolean" },
      } });
      const { store } = getStore(values);
      await primeReviewContext(store);
      const result = store.queue().effectiveQueue({ actor: agentName(values.actor), scope: values.scope,
        pickup: values["any-assignee"] ? null : store.members() });
      if (result.scope) console.log(`scope    ${result.scope.identifier} (${result.scope.kind}) ${result.scope.title}`);
      for (const row of result.skipped) {
        const reason = row.eligibility === "assigned_to_other_member" ? "(assigned to " + row.detail?.assignee + ")"
          : row.eligibility.padEnd(9) + " " + (row.reason ?? "");
        console.log("skipped  " + row.identifier.padEnd(9) + " " + reason);
      }
      const { next } = result;
      if (!next) return console.log(`next     (nothing eligible${result.scope ? " in scope" : ""})`);
      console.log(`next     ${next.identifier} (position ${next.position}) ${next.title}`);
      if (next.reviewSummary) console.log(next.reviewSummary);
      printPickup(next);
      const stage = result.nextOnFlow ? stageBlockText(store, next.issueId) : null;
      if (stage) console.log(indentBlock(stage, "  "));
      break;
    }

    /** `staple attention` — the work waiting on a person (src/commands/attention.ts). */
    case "attention": {
      const { runAttentionCommand } = await import("./commands/attention.js");
      await runAttentionCommand(rest);
      break;
    }

    /** `staple catchup` — read-only catch-up briefing for stale or drifted work (src/commands/catchup.ts). */
    case "catchup": {
      const { runCatchupCommand } = await import("./commands/catchup.js");
      runCatchupCommand(rest);
      break;
    }

    /** `staple run` — autopilot runs over the queue, an epic or a milestone (src/commands/run.ts). */
    case "run": {
      // `drive` is async and long-lived; it parses its own options (src/commands/run-drive.ts).
      if (rest[0] === "drive") {
        const { runDriveCommand } = await import("./commands/run-drive.js");
        runDriveCommand(rest.slice(1));
      }
      // `hook` is called by agent CLIs and answers in their format (src/commands/run-hook.ts).
      else if (rest[0] === "hook") {
        const { runHookCommand } = await import("./commands/run-hook.js");
        runHookCommand(rest.slice(1));
      } else {
        if (["continue", "status"].includes(rest[0] ?? "") && !asksForHelp(rest)) await primeCommandReviews(rest);
        const { runRunCommand } = await import("./commands/run.js");
        runRunCommand(rest);
      }
      break;
    }

    /**
     * `staple cloud` — connection and credential lifecycle (STA-71). Thin
     * delegation, like `queue` and `milestone`: the logic, and in particular
     * every decision about what may touch the network, lives in
     * `src/commands/cloud.ts` and `src/core/cloud/`.
     *
     * The command module handles its own async failures. It is the first
     * command in the tree that awaits anything, and the top-level `catch`
     * below is synchronous — see `settle()` there.
     */
    case "cloud": {
      const { runCloudCommand } = await import("./commands/cloud.js");
      runCloudCommand(rest);
      break;
    }

    /** `staple budget` — provider budget telemetry, machine-level (src/commands/budget.ts). */
    case "budget": {
      const { runBudgetCommand } = await import("./commands/budget.js");
      runBudgetCommand(rest);
      break;
    }

    /** `staple labs` — experiments, person-only to switch (src/commands/labs.ts). */
    case "labs": {
      const { runLabsCommand } = await import("./commands/labs.js");
      runLabsCommand(rest);
      break;
    }

    /**
     * `staple flow`: flows, their drafts, versions and proposals (src/commands/flow.ts), and a
     * ticket's reviews, checks and findings (src/commands/flow-records.ts), and what came of the
     * stage it is in (src/commands/flow-outcome.ts).
     */
    case "flow": {
      const { runFlowCommand } = await import("./commands/flow.js");
      await runFlowCommand(rest);
      break;
    }

    case "migrate": {
      const { values } = parseArgs({
        args: rest,
        options: { dir: { type: "string" }, yes: { type: "boolean" }, json: { type: "boolean" } },
      });
      runMigrateCommand({ dir: values.dir, yes: values.yes === true, json: values.json === true });
      break;
    }

    /**
     * `staple settings` — R6d (STA-179). The WORKSPACE twin of `config`: every
     * registered workspace setting with its effective value and provenance,
     * one by key, or a write. Reads and writes go through the store, so the
     * value and `source` printed here are the object `/api/settings` serves and
     * `get_setting` answers — one shape on every surface, and a global key is
     * refused with the sentence that names `staple config set`.
     */
    case "settings": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ...common, person: { type: "boolean" } } });
      const { store } = getStore(values);
      const sub = positionals[0] ?? "ls";
      // A structured value (kinds.appearance is a map) prints as JSON rather
      // than "[object Object]"; a scalar prints as itself.
      const shown = (value: unknown) =>
        typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
      const line = (view: SettingValueView) =>
        console.log(
          `${view.key} = ${view.redacted ? "<redacted>" : shown(view.value)}  (${view.source})` +
            (view.source === "env" ? `  locked by STAPLE_LABS; stored ${view.stored === null ? "nothing" : shown(view.stored)}` : ""),
        );
      switch (sub) {
        case "ls": {
          const views = store.settingValues();
          if (values.json) outJson(views);
          else for (const view of views) line(view);
          break;
        }
        case "get": {
          const key = positionals[1];
          if (!key) throw new StapleError("validation", "usage: staple settings get <key>");
          const view = store.settingValue(key);
          if (values.json) outJson(view);
          else line(view);
          break;
        }
        case "set": {
          const key = positionals[1];
          const raw = positionals[2];
          if (!key || raw === undefined) throw new StapleError("validation", "usage: staple settings set <key> <value>");
          const definition = requireSettingDefinition(key, "workspace");
          const name = values.person ? configuredHumanName() : null;
          if (values.person && !name) throw new StapleError("validation", '--person needs your name: run `staple config set humanName "Your Name"` first.');
          // --person records the write as the person's decision, which a person-only setting needs.
          const view = store.setSetting(key, coerceSettingInput(definition, raw, `workspace ${store.slug}`), name ?? agentName(), values.person ? { via: "cli" } : null);
          if (values.json) outJson(view);
          else line(view);
          break;
        }
        default:
          throw new StapleError("validation", `Unknown subcommand "${sub}". Use: ls, get, set`);
      }
      break;
    }

    default: {
      const message = `Unknown command "${command}". Run \`staple help\`.`;
      if (jsonMode) {
        console.error(JSON.stringify({ code: "validation", message, retryable: false }));
      } else {
        console.error(message);
      }
      process.exitCode = EXIT_CODES.validation;
    }
  }
}

try {
  await main();
  sayRenumberNotices(jsonMode);
} catch (error) {
  sayRenumberNotices(true);
  // parseArgs failures (unknown option, missing value) are usage errors, not
  // transient faults — classify them as validation so the retry bit stays honest.
  const parseCode = (error as NodeJS.ErrnoException)?.code;
  const normalized =
    typeof parseCode === "string" && parseCode.startsWith("ERR_PARSE_ARGS")
      ? new StapleError("validation", (error as Error).message)
      : error;
  const envelope = errorEnvelope(normalized);
  if (jsonMode) {
    console.error(JSON.stringify(envelope));
  } else if (normalized instanceof StapleError) {
    /**
     * `normalized`, not `error`.
     *
     * The normalisation above already turns a `parseArgs` failure into a `validation`
     * `StapleError` and the exit code came from it — but this branch tested the ORIGINAL, so
     * every usage error fell through to `console.error(error)` and printed a raw Node stack
     * trace. Tree-wide: `staple ls --bogus` did it too, and `--json` was always fine.
     *
     * It bit hardest where two sibling commands spell a consent differently —
     * `hub registry publish --enable` versus `hub registry backup enable` — so
     * `backup --enable` is the natural typo and it stack-traced instead of saying what was
     * wrong.
     */
    console.error(`error(${normalized.code}): ${normalized.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = normalized instanceof StapleError && normalized.detail?.code === "overlap_hold"
    ? EXIT_CODES.out_of_order : exitCodeFor(envelope.code);
}

/**
 * S10: the CLI's entire automatic-sync registration.
 *
 * Contract: `design/sync.md`, "Three consents" — *"After automatic — bounded
 * triggers only … A tracker command never blocks indefinitely on the sync service."*
 *
 * **After the command, never around it.** Output is printed, `process.exitCode`
 * is set, and the error envelope is on stderr before this line is reached, so
 * there is no path by which an automatic sync can change what a script sees from
 * any of the thirty commands above. That is what makes it safe to have a trigger
 * on `checkout` at all: the claim is taken and reported exactly as it is today,
 * and only then does this device mention it to anybody.
 *
 * **Silent unless it was asked for.** `runCommandTrigger` returns
 * `skipped/no-connections` after a single `existsSync` on a machine that has
 * never connected a repository, and `skipped/manual` after one further file read
 * on a connected machine that never ran `staple cloud auto on`. Neither path
 * opens a database and neither loads `core/cloud/sync.js`, so the zero-network
 * invariant here is structural rather than checked.
 *
 * **Only after a command that worked.** A `validation` failure means the argv was
 * not a command; synchronizing on the strength of it would be a network request
 * caused by a typo.
 */
// `main` assigned it; TypeScript does not follow the assignment through the call.
const invoked = invocation as NormalizedArgv | null;
if (!process.exitCode && invoked?.command !== undefined && CLI_COMMAND_TRIGGERS[invoked.command] !== undefined) {
  try {
    /**
     * Both guards, deliberately. `runCommandTrigger` absorbs its own failures, so
     * neither should ever fire — but this is the last statement in the process and
     * an escape from it would print an unhandled rejection *after* a command that
     * had already succeeded and reported. Belt and braces is the right amount of
     * caution for a line whose entire job is to be optional.
     */
    void runCommandTrigger(invoked.command, invoked.args, {
      home: stapleHome(),
      dbPath: lastResolvedDbPath,
    }).catch(() => undefined);
  } catch {
    /* an unusable home is `staple doctor`'s to report, not a background sync's */
  }
}
