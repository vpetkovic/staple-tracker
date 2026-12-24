/**
 * `staple budget` — provider budget telemetry (design/execution-telemetry.md): ingesting
 * readings, the operator's opt-in and source bindings, and reading them back.
 * Machine-level: it reads and writes the staple home, never a workspace.
 *
 *   budget [--account A] [--reserve P]     each account's current windows and pressure (get_budget)
 *   budget history --account A [--since T] [--limit N] [--cursor C]   (list_budget_samples)
 *   budget forget <reading-id>... [--yes]   (forget_budget_samples)
 *   budget ingest --source host-usage
 *   budget ingest --source claude-statusline [--tee] [--account A] [--config-dir D]
 *   budget ingest --source codex-rollout <file> [--account A]
 *   budget ingest --source manual --account A --limit-key K --used P [--resets-at T] [--provider P]
 *   budget capture [on|off]
 *   budget bind --source claude-statusline|codex-rollout --account A [--provider P] [--config-dir D | --codex-home D]
 *   budget unbind --source claude-statusline|codex-rollout [--config-dir D | --codex-home D]
 *   budget bindings
 *   budget setup [--claude-account A] [--codex-account B] [--claude-config-dir D] [--codex-home D]
 *                [--no-statusline] [--no-watcher] [--interval MIN] [--live] [--yes]
 *   budget unsetup [--yes]
 *   budget status
 *   budget live [on|off] [--yes]
 *   budget collect [--max-files N] [--quiet]
 *
 * `ingest` calls the same `ingestBudget` the MCP tool `record_budget_sample` calls; the
 * two reads call `readBudget` and `listBudgetSamples`, as `get_budget` and
 * `list_budget_samples` do. setup, unsetup, status and collect call the collection
 * service (`core/telemetry/collection/service.ts`), as the UI server's
 * `/api/budget/collection` routes do.
 */
import { readSync, writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { stapleHome } from "../config/home.js";
import { StapleError } from "../core/types.js";
import {
  accountRequired,
  bindBudgetSource,
  parseBindingSource,
  budgetConfig,
  setBudgetCapture,
  setLivePolling,
  unbindBudgetSource,
  type BudgetConfigView,
} from "../core/telemetry/budget-config.js";
import { collectClaudeTranscripts } from "../core/telemetry/collection/claude-collect.js";
import { collectCodexRollouts } from "../core/telemetry/collection/codex-collect.js";
import { ingestHostUsage } from "../core/telemetry/sources/host-usage.js";
import { INGEST_SOURCES, ingestBudget, type IngestResult, type IngestSource } from "../core/telemetry/ingest.js";
import { attemptLinkerFor } from "../core/telemetry/attempt-link.js";
import { forgetBudgetSamples, type ForgetLimitView, type ForgetResult } from "../core/telemetry/budget-forget.js";
import { listBudgetSamples, readBudget, type BudgetView, type HistorySample, type LimitReading } from "../core/telemetry/read-budget.js";
import {
  applyBudgetSetup,
  applyBudgetUnsetup,
  budgetCollectionStatus,
  collectBudgetNow,
  planBudgetSetup,
  planBudgetUnsetup,
  type CollectionOutcome,
  type CollectionPlan,
  type CollectionStatus,
  type CollectNowResult,
} from "../core/telemetry/collection/service.js";
import { USAGE_POLLERS } from "../core/telemetry/polling/registry.js";
import { usagePollingStatus, type PollingStatus, type PollRun } from "../core/telemetry/polling/run.js";
import { settle } from "./cloud.js";
import type { TelemetryPage } from "../core/telemetry/read-page.js";
import { limitFlag } from "./attempts.js";

const USAGE = "Use: history, forget, ingest, capture, bind, unbind, bindings, setup, unsetup, status, live, collect (staple budget --help)";

const HELP = `staple budget — provider budget telemetry on this machine (design/execution-telemetry.md)

  budget [--account A] [--reserve P]    each account's limits: the current window, its
              latest reading, the high-water remaining percent and status, and the
              window's pressure: its observed pace against the sustainable pace that
              keeps P% (default: a provisional 20%) at the reset. Pressure is
              provisional until the admission policy defines it. Unknown is shown as
              unknown with its reason, never as 0
  budget history --account A [--since T] [--limit N] [--cursor C]
              one account's readings, oldest first; T is an instant or a duration
              (2h = two hours ago); --limit defaults to 50, at most 500; gaps where
              capture was not running are listed
  budget forget <reading-id>... [--yes]
              remove readings that should never have been stored (a test payload
              piped through the live ingest, say). Ids are full ids from budget
              history --json, or prefixes of 8+ characters that name exactly one
              reading; an unknown, short or ambiguous id is refused and nothing is
              removed. Cannot be undone: a forgotten reading is never re-read,
              not even from a Codex rollout. Without --yes it
              only previews, exit 2: each reading and its window, what the window
              becomes, and each limit's current window and reading before and
              after. A window left with no reading is removed, and a window it had
              superseded stands again. A replay of the same input stays removed; a
              new observation is stored. One audit line goes to logs/budget-collect.log
  budget ingest --source host-usage     read one schemaVersion 1 usage event from stdin
  budget ingest --source claude-statusline [--tee] [--account A] [--config-dir D]
              read one Claude Code status-line JSON from stdin; --tee writes the input
              back to stdout byte for byte, so staple can sit in front of the
              status-line command you already use:  staple budget ingest
              --source claude-statusline --tee | your-statusline-command
  budget ingest --source codex-rollout <file> [--account A]
              one ~/.codex/sessions rollout; fork-copied history is skipped and a
              replay stores nothing twice
  budget ingest --source manual --account A --limit-key K --used P [--resets-at T] [--provider P]
              a reading typed from /usage or /status; T is an instant or what the
              screen shows as a duration (3h), converted at capture
  budget ingest --source provider --provider P --account A --limit-key K --used PERCENT
              [--resets-at ISO] [--observed-at ISO] [--window-seconds N] [--harness H --harness-session ID]
              an account quota reported by a provider, never context occupancy. Capture must be on.
  budget capture [on|off]               budget capture is opt-in and off by default
  budget bind --source claude-statusline|codex-rollout --account A [--provider P]
              [--config-dir D | --codex-home D] [--replace-source S [--replace-dir D]]
              name the account a harness home spends from (CLAUDE_CONFIG_DIR or
              ~/.claude; CODEX_HOME or ~/.codex; a path given must be absolute or
              start with ~). Without a binding or --account, ingestion is refused
              and nothing is stored under a guessed account. --replace-source edits
              an existing binding (of home D, default as above) into this one in
              one write; refused when another binding already holds the new home
  budget unbind --source S [--config-dir D | --codex-home D]
  budget bindings                       capture state and every binding

Automatic collection (one explicit consent; nothing changes without --yes)
  budget setup [--claude-account A] [--codex-account B] [--claude-config-dir D]
              [--codex-home D] [--no-statusline] [--no-watcher] [--interval MIN] [--live] [--yes]
              capture on, the two bindings, a status-line wrapper in front of the
              Claude statusLine command you already have (settings.json backed up
              first), and a launch agent that runs budget collect every MIN minutes
              (default 5; macOS; elsewhere it prints a cron line); --live also turns
              live polling on (below). Without --yes it prints what it would change
              and changes nothing. Re-running is a no-op
  budget unsetup [--yes]                reverse exactly what setup changed: the
              original statusLine command back byte for byte, the agent unloaded
              and deleted, capture and bindings back to what they were before
  budget status                         capture, each source's newest reading and
              its age, the wrapper and the watcher (loaded? last run, last error)
              and every problem found
  budget live [on|off] [--yes]         live polling, off by default: on every collect
              (at most every 4 min per account) ask each bound provider for the
              account's current usage (api.anthropic.com for a Claude Code config
              directory, chatgpt.com for a Codex home) with the sign-in that tool
              already keeps on this computer: read when asked, sent only to that
              host, never stored, logged or refreshed. \`on\` without --yes prints what
              it would do and changes nothing; \`off\` needs no --yes
  budget collect [--max-files N] [--quiet]
              read changed Claude transcripts and Codex rollouts (newest first,
              at most N per provider, default 100), then, when live polling is
              on, ask each bound provider once; what the watcher runs

Samples and limit windows live in this machine's hub.db and never replicate.
Ingestion reads stdin and local files only and makes no network call; only live
polling does, and only after its own consent.`;

const MARK: Record<string, string> = { change: "+", unchanged: "=", skip: "-", refuse: "!" };

function sayPlan(plan: CollectionPlan): void {
  for (const step of plan.steps) console.log(`  ${MARK[step.action]} ${step.part.padEnd(15)} ${step.summary}`);
}

function planText(plan: CollectionPlan): string {
  return plan.steps.map((step) => `  ${MARK[step.action]} ${step.part.padEnd(15)} ${step.summary}`).join("\n");
}

function sayOutcome(outcome: CollectionOutcome): void {
  if (outcome.applied.length === 0) console.log(`${outcome.plan.action}: nothing to change`);
  else console.log(`${outcome.plan.action}: ${outcome.applied.length} change(s) made`);
  sayPlan(outcome.plan);
  const problems = outcome.status.problems;
  if (problems.length > 0) console.log(`problems: ${problems.map((problem) => problem.code).join(", ")} (staple budget status)`);
}

const age = (seconds: number | null): string => {
  if (seconds === null) return "never";
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
};

function sayStatus(status: CollectionStatus): void {
  console.log(`capture    ${status.budgetCapture ? "on" : "off"}${status.setup.recorded ? `  (set up ${status.setup.setupAt})` : ""}`);
  if (status.sources.length === 0) console.log("sources    none bound");
  for (const source of status.sources) {
    const last = source.lastReading === null ? "no reading yet" : `last reading ${source.lastReading.observedAt} (stored ${age(source.lastReading.ageSeconds)})`;
    console.log(`  ${source.source.padEnd(23)} ${source.accountRef.padEnd(16)} ${last}`);
  }
  for (const line of status.statusline) console.log(`statusline ${line.state.padEnd(14)} ${line.settingsPath}`);
  const w = status.watcher;
  if (w.supported) {
    console.log(`watcher    ${w.installed ? "installed" : "not installed"}, ${w.loaded ? "loaded" : "not loaded"}${w.intervalMinutes !== null ? `, every ${w.intervalMinutes} min` : ""}`);
  } else console.log(`watcher    no launch agent on ${status.platform}; schedule: ${w.cronLine}`);
  if (w.lastRun !== null) {
    const run = w.lastRun;
    console.log(`  last run ${run.at} (${age(w.lastRunAgeSeconds)}): ${run.skippedReason ?? `${run.ingested} read, ${run.storedCount} stored, ${run.deferred} deferred, ${run.errors.length} error(s)`}`);
  } else console.log("  last run never");
  if (w.lastError !== null) console.log(`  last error ${w.lastError.at}: ${w.lastError.message}`);
  sayPolling(status.polling);
  if (status.problems.length === 0) console.log("problems   none");
  for (const problem of status.problems) console.log(`  ! ${problem.code}: ${problem.message}`);
}

function sayCollect(result: CollectNowResult): void {
  if (result.claude?.scanned) console.log(`collect: ${result.claude.ingested} Claude transcript(s) read, ${result.claude.failed} failed`);
  if (result.skippedReason === "no_codex_binding") {
    console.log(`collect: ${result.ingested} Codex rollout(s) read for tokens. No binding for plan limits.`);
  } else if (result.skippedReason !== null) {
    const why = { capture_disabled: "budget capture is off", no_codex_binding: "no codex-rollout binding", locked: "another collect is running" }[result.skippedReason];
    console.log(`collect: nothing read (${why})`);
  } else {
    console.log(`collect: ${result.scanned} rollout(s) seen, ${result.changed} new or grown, ${result.ingested} read, ${result.storedCount} reading(s) stored, ${result.deferred} left for the next run`);
    for (const error of result.errors) console.log(`  ! ${error.file}: ${error.message}`);
  }
  sayPoll(result.poll);
  for (const hub of result.proxies.outcomes) {
    const word = { polled: `${hub.accounts} account(s) checked, ${hub.readingsAdded} reading(s) stored`, failed: "failed", fresh: "not asked (checked recently)", busy: "not asked (another check is running)" }[hub.outcome];
    console.log(`cliproxy: ${hub.label} (${hub.id}) ${word}${hub.accountsFailed > 0 ? `, ${hub.accountsFailed} could not be read` : ""}`);
    if (hub.message !== null) console.log(`  ! ${hub.message}`);
  }
}

const POLL_WORD: Record<string, string> = {
  stored: "checked",
  failed: "failed",
  fresh: "not asked (checked recently)",
  deferred: "not asked (the provider asked us to wait)",
  busy: "not asked (another check is running)",
  skipped: "checked, nothing stored (a setting changed meanwhile)",
};

function sayPoll(poll: PollRun): void {
  if (!poll.enabled) {
    if (poll.skippedReason === "live_polling_off") console.log("live poll: off (staple budget live on)");
    return;
  }
  for (const outcome of poll.outcomes) {
    const stored = outcome.outcome === "stored" ? `, ${outcome.storedCount} reading(s) stored` : "";
    const idle = outcome.idle.length > 0 && outcome.outcome === "stored" ? `; no window running: ${outcome.idle.join(", ")}` : "";
    console.log(`live poll: ${outcome.name} (${outcome.accountRef}) ${POLL_WORD[outcome.outcome]}${stored}${idle}`);
    if (outcome.failure !== null && (outcome.outcome === "failed" || outcome.outcome === "deferred")) console.log(`  ! ${outcome.failure.message}`);
  }
}

function sayPolling(polling: PollingStatus): void {
  console.log(`live poll  ${polling.livePolling ? (polling.active ? "on" : "on, but capture is off") : "off"}`);
  for (const provider of polling.providers) {
    const last = provider.lastAttemptAt === null ? "never checked" : `last checked ${provider.lastAttemptAt}`;
    const state = provider.failure !== null ? `: ${provider.failure.message}` : provider.lastSuccessAt !== null ? ", ok" : "";
    console.log(`  ${provider.name.padEnd(8)} ${provider.accountRef.padEnd(16)} ${provider.host.padEnd(18)} ${last}${state}`);
  }
}

function positiveNumber(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value)) throw new StapleError("validation", `${flag} takes a number; got "${raw}".`);
  return value;
}

const PARK = new Int32Array(new SharedArrayBuffer(4));

/** Read fd 0 to EOF as bytes, so a passthrough is byte for byte (no decode, no re-encode). */
function readStdinBytes(fd = 0): Buffer {
  const chunks: Buffer[] = [];
  const chunk = Buffer.alloc(64 * 1024);
  for (;;) {
    let read = 0;
    try {
      read = readSync(fd, chunk, 0, chunk.length, null);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAGAIN") {
        Atomics.wait(PARK, 0, 0, 20);
        continue;
      }
      if (code === "EOF") break;
      throw error;
    }
    if (read === 0) break;
    chunks.push(Buffer.from(chunk.subarray(0, read)));
  }
  return Buffer.concat(chunks);
}

/**
 * Write every byte to fd 1, parking on a non-blocking pipe that is momentarily full. A reader
 * that has gone away (EPIPE) ends the echo, not the command: the reading is still ingested.
 */
function writeAllBytes(bytes: Buffer, fd = 1): void {
  let offset = 0;
  while (offset < bytes.length) {
    try {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAGAIN") {
        Atomics.wait(PARK, 0, 0, 5);
        continue;
      }
      if (code === "EPIPE") return;
      throw error;
    }
  }
}

/**
 * Whether to echo stdin before argv is parsed: any spelling of `--tee` (`--tee`,
 * `--tee=true`, even a malformed `--tee=`), unless `--source` names a source that takes
 * no stdin. That combination is refused below without reading stdin at all, so a caller
 * that never closes stdin is not left blocked.
 */
function preParseTee(argv: readonly string[]): boolean {
  if (!argv.some((arg) => arg === "--tee" || arg.startsWith("--tee="))) return false;
  let source: string | undefined;
  argv.forEach((arg, i) => {
    if (arg === "--source") source = argv[i + 1];
    else if (arg.startsWith("--source=")) source = arg.slice("--source=".length);
  });
  return source === undefined || source === "claude-statusline";
}

function sayIngest(result: IngestResult): void {
  const skipped = Object.entries(result.skipped)
    .map(([reason, count]) => `${reason} ${count}`)
    .join(", ");
  console.log(
    `${result.accountRef} (${result.provider}, ${result.accountSource === "flag" ? "--account" : "bound"}): stored ${result.storedCount}` +
      (skipped === "" ? "" : `, skipped ${skipped}`),
  );
  for (const outcome of result.outcomes) {
    if (!outcome.stored) continue;
    const s = outcome.sample;
    const reset = s.resetsAt === null ? "no reset reported" : `resets ${s.resetsAt}`;
    console.log(`  ${s.limitKey.padEnd(22)} ${String(s.usedPercent).padStart(5)}% used  ${reset}${s.heartbeat ? "  (heartbeat)" : ""}`);
  }
}

const percent = (value: number | null, reason: string | undefined): string => (value === null ? `unknown (${reason ?? "no reading"})` : `${value}%`);

const perHour = (value: number): string => `${Math.round(value * 10) / 10}%/h`;

/** The pressure line of one limit: measured pace, then the provisional forecast figures. */
function pressureLine(pressure: LimitReading["pressure"]): string {
  const why = (field: string): string => {
    const code = pressure.missing[field] ?? "no reason";
    const inputs = pressure.missingInputs[field];
    return code === "input_missing" && inputs ? inputs.join(", ") : code;
  };
  const observed = pressure.observed === null ? `pace unknown (${why("observed")})` : `pace ${perHour(pressure.observed.percentPerHour)}`;
  const sustainable = pressure.sustainablePercentPerHour === null ? `sustainable unknown (${why("sustainablePercentPerHour")})` : `sustainable ${perHour(pressure.sustainablePercentPerHour)}`;
  const state =
    pressure.state === null
      ? `pressure unknown (${why("state")})`
      : `pressure ${pressure.ratio === null ? why("ratio") : `x${pressure.ratio.toFixed(2)}`} ${pressure.state.toUpperCase()}`;
  return `    ${observed}  ${sustainable}  ${state}`;
}

function sayBudget(view: BudgetView): void {
  console.log(`reserve ${view.reserve.percent}%${view.reserve.source === "provisional_default" ? " (provisional default)" : ""}; pressure is provisional`);
  if (view.accounts.length === 0) console.log(`no accounts (capture ${view.budgetCapture ? "on" : "off"}; staple budget bind names one)`);
  for (const account of view.accounts) {
    console.log(`${account.accountRef}${account.provider ? ` (${account.provider})` : ""}${account.limits.length === 0 ? `  ${account.missing.limits ?? "no readings"}` : ""}`);
    for (const limit of account.limits) {
      const reset = limit.window?.resetsAt ? ` resets ${limit.window.resetsAt}` : "";
      const stale = limit.stale ? "  (stale)" : "";
      console.log(`  ${limit.limitKey.padEnd(22)} ${(limit.status ?? "-").padEnd(8)} remaining ${percent(limit.remainingPercent, limit.missing.remainingPercent)}${reset}${stale}`);
      console.log(pressureLine(limit.pressure));
    }
  }
}

/** How a reading arrived, in the words the page uses. */
function sourceWord(kind: string): string {
  return ({ claude_code_statusline: "status line", codex_rollout: "Codex rollout", operator_manual: "typed", usage_poll: "live check" } as Record<string, string>)[kind] ?? kind;
}

function sayHistory(page: TelemetryPage<HistorySample>): void {
  if (page.items.length === 0) console.log("no readings");
  for (const s of page.items) {
    const byId = new Map(page.items.map((item) => [item.id, item]));
    const overruled = s.contradictedBy === null ? undefined : byId.get(s.contradictedBy);
    const counting = s.counted
      ? ""
      : s.contradictedBy !== null
        ? `  (not counted: a later live check read ${overruled?.usedPercent === undefined || overruled.usedPercent === null ? "lower" : `${overruled.usedPercent}%`}${overruled ? ` at ${overruled.observedAt}` : ""})`
        : "  (not counted yet: above the latest live check, until the next one confirms it)";
    console.log(
      `${s.observedAt}  ${s.limitKey.padEnd(22)} ${String(s.usedPercent).padStart(5)}% used  ${sourceWord(s.source.kind)}${s.heartbeat ? "  (heartbeat)" : ""}${s.regression ? "  (regression)" : ""}${counting}`,
    );
  }
  for (const gap of page.coverage.gaps) console.log(`  gap ${gap.from} -> ${gap.to} (${gap.reason})`);
  if (page.truncated) console.log(`more: --cursor ${page.nextCursor}`);
}

const limitViewText = (view: ForgetLimitView): string => {
  if (view.window === null) return "no window";
  const reading = view.latestSample === null ? "no reading" : `latest ${view.latestSample.usedPercent}% at ${view.latestSample.observedAt}`;
  const remaining = view.remainingPercent === null ? "remaining unknown" : `${view.remainingPercent}% left`;
  return `${view.status ?? "-"} window resets ${view.window.resetsAt ?? "never"}, ${remaining}, ${reading}`;
};

/** The forget preview, and after --yes the same lines as what was done. */
function forgetText(result: ForgetResult): string {
  const lines = [result.applied ? `removed ${result.readings.length} reading(s)` : `would remove ${result.readings.length} reading(s)`];
  for (const r of result.readings) {
    lines.push(`  ${r.id}  ${r.accountRef} ${r.limitKey}  ${r.usedPercent}% used  resets ${r.resetsAt ?? "not reported"}  observed ${r.observedAt}`);
  }
  for (const w of result.windows) {
    const what =
      w.outcome === "removed"
        ? "removed (no reading left)"
        : `kept, ${w.samplesLeft} reading(s) left${w.rederivedFrom === null ? "" : `; its opening reading goes, so it takes its reset from ${w.rederivedFrom}`}`;
    lines.push(`  window ${w.windowId} (${w.accountRef} ${w.limitKey}, resets ${w.resetsAt ?? "never"}): ${what}`);
    for (const r of w.released) lines.push(`    releases ${r.windowId} (resets ${r.resetsAt ?? "never"}): ${r.supersededBy === null ? "stands again" : `still superseded by ${r.supersededBy}`}`);
  }
  for (const limit of result.limits) {
    lines.push(`  ${limit.accountRef} ${limit.limitKey}`);
    lines.push(`    before: ${limitViewText(limit.before)}`);
    lines.push(`    after:  ${limitViewText(limit.after)}`);
  }
  lines.push(result.note);
  return lines.join("\n");
}

function sayConfig(view: BudgetConfigView): void {
  console.log(`capture  ${view.budgetCapture ? "on" : "off"}`);
  if (view.bindings.length === 0) console.log("bindings none");
  for (const binding of view.bindings) {
    const where = binding.source === "claude_code_statusline" ? binding.configDir : binding.home;
    console.log(`  ${binding.source.padEnd(23)} ${where}  ->  ${binding.accountRef} (${binding.provider})`);
  }
  if (view.unknownBindings > 0) console.log(`  (${view.unknownBindings} binding(s) from a newer staple, kept and not used)`);
  for (const invalid of view.invalidBindings) {
    console.log(`  ! bindings[${invalid.index}] ${invalid.problem}; kept, NOT used. Re-bind that home to replace it.`);
  }
}

/**
 * Without --yes: a plan with nothing to change is printed and exits 0; one that would
 * change something is the refusal `staple install` gives, with the plan as its detail, so
 * a --json caller reads the plan off the error path. Nothing has been written either way.
 */
function refuseWithoutYes(plan: CollectionPlan, json: boolean): void {
  if (plan.changes === 0 && plan.refusals === 0) {
    if (json) console.log(JSON.stringify({ plan, applied: [] }));
    else {
      console.log(`${plan.action}: nothing to change`);
      sayPlan(plan);
    }
    return;
  }
  if (plan.refusals > 0) {
    throw new StapleError("validation", `budget ${plan.action} is refused; nothing was changed.\n${planText(plan)}`, { reason: "plan_refused", plan });
  }
  throw new StapleError(
    "validation",
    `Refusing to ${plan.action === "setup" ? "set up budget collection" : "undo budget collection"} without --yes. Nothing was changed. The plan:\n${planText(plan)}\nRe-run with --yes to apply it.`,
    { reason: "consent_required", plan },
  );
}

export function runBudgetCommand(argv: string[]): void {
  // Through FIRST, before argv is even parsed: a typo in the flags must not blank the
  // operator's status line. Only the refusal that follows goes to stderr.
  const teeBytes = preParseTee(argv) ? readStdinBytes() : null;
  if (teeBytes !== null) writeAllBytes(teeBytes);
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      source: { type: "string" },
      tee: { type: "boolean" },
      account: { type: "string" },
      provider: { type: "string" },
      "config-dir": { type: "string" },
      "codex-home": { type: "string" },
      "replace-source": { type: "string" },
      "replace-dir": { type: "string" },
      harness: { type: "string" },
      "harness-session": { type: "string" },
      "window-seconds": { type: "string" },
      "observed-at": { type: "string" },
      "limit-key": { type: "string" },
      used: { type: "string" },
      "resets-at": { type: "string" },
      since: { type: "string" },
      limit: { type: "string" },
      cursor: { type: "string" },
      reserve: { type: "string" },
      "claude-account": { type: "string" },
      "codex-account": { type: "string" },
      "claude-config-dir": { type: "string" },
      "no-statusline": { type: "boolean" },
      "no-watcher": { type: "boolean" },
      interval: { type: "string" },
      "max-files": { type: "string" },
      live: { type: "boolean" },
      yes: { type: "boolean" },
      quiet: { type: "boolean" },
      "native-only": { type: "string" },
    },
  });
  const [sub, ...args] = positionals;
  const json = values.json === true;
  const home = stapleHome();
  const print = (value: unknown, human: () => void): void => {
    if (json) console.log(JSON.stringify(value));
    else human();
  };

  if (values.help === true || sub === "help") {
    console.log(HELP);
    return;
  }

  switch (sub) {
    case undefined: {
      const view = readBudget(home, { account: values.account, reserve: values.reserve });
      print(view, () => sayBudget(view));
      return;
    }
    case "history": {
      if (values.account === undefined) throw new StapleError("validation", "budget history needs --account: the label of the account to read.");
      const page = listBudgetSamples(home, { account: values.account, since: values.since, limit: limitFlag(values.limit), cursor: values.cursor });
      print(page, () => sayHistory(page));
      return;
    }
    case "forget": {
      const result = forgetBudgetSamples({ ids: args, confirm: values.yes === true, via: "cli" }, { home });
      if (!result.applied) {
        throw new StapleError("validation", `${forgetText(result)}\nRefusing to remove readings without --yes. Nothing was removed. Re-run with --yes to remove them.`, {
          reason: "consent_required",
          preview: result,
        });
      }
      print(result, () => console.log(forgetText(result)));
      // The removal was committed; only its audit line failed. Said, and still exit 0.
      for (const warning of result.warnings) console.error(`warning: ${warning}`);
      return;
    }
    case "ingest": {
      if (values.source === "host-usage") {
        if (values.tee) throw new StapleError("validation", "--tee applies to claude-statusline only.");
        const result = ingestHostUsage(home, () => readStdinBytes().toString("utf8"));
        return print(result, () => console.log("Recorded host usage."));
      }
      const source = values.source as IngestSource | undefined;
      if (source === undefined || !(INGEST_SOURCES as readonly string[]).includes(source)) {
        throw new StapleError("validation", `--source must be one of ${INGEST_SOURCES.join(", ")}, host-usage.`);
      }
      if (values.tee === true && source !== "claude-statusline") {
        throw new StapleError("validation", "--tee passes a status line through; it applies to --source claude-statusline only.");
      }
      const input = source === "claude-statusline" ? (teeBytes ?? readStdinBytes()).toString("utf8") : undefined;
      const result = ingestBudget(
        {
          source,
          input,
          configDir: values["config-dir"],
          file: source === "codex-rollout" ? args[0] : undefined,
          account: values.account,
          provider: values.provider,
          limitKey: values["limit-key"],
          harness: values.harness,
          harnessSession: values["harness-session"],
          observedAt: values["observed-at"],
          windowSeconds: values["window-seconds"] === undefined ? undefined : Number(values["window-seconds"]),
          used: values.used,
          resetsAt: values["resets-at"],
        },
        // Each reading names the one open attempt from its session on this machine, if there is one.
        { home, operator: true, attemptLinker: attemptLinkerFor(home) },
      );
      // With --tee, stdout belongs to the status line and carries nothing else.
      if (values.tee !== true) print(result, () => sayIngest(result));
      return;
    }
    case "capture": {
      const [state] = args;
      if (state === undefined) {
        const view = budgetConfig(home);
        print({ budgetCapture: view.budgetCapture }, () => console.log(`capture  ${view.budgetCapture ? "on" : "off"}`));
        return;
      }
      if (state !== "on" && state !== "off") throw new StapleError("validation", `budget capture takes on or off; got "${state}".`);
      const view = setBudgetCapture(home, state === "on");
      print(view, () => sayConfig(view));
      return;
    }
    case "bind": {
      if (values.account === undefined) accountRequired();
      const source = parseBindingSource(values.source);
      if (values["replace-dir"] !== undefined && values["replace-source"] === undefined) {
        throw new StapleError("validation", "--replace-dir names the home of the binding being replaced; pass --replace-source with it.");
      }
      const replaceSource = values["replace-source"] === undefined ? undefined : parseBindingSource(values["replace-source"], "--replace-source");
      const view = bindBudgetSource(home, {
        source,
        account: values.account,
        provider: values.provider,
        configDir: values["config-dir"],
        codexHome: values["codex-home"],
        replacing:
          replaceSource === undefined
            ? undefined
            : replaceSource === "claude_code_statusline"
              ? { source: replaceSource, configDir: values["replace-dir"] }
              : { source: replaceSource, codexHome: values["replace-dir"] },
      });
      print(view, () => sayConfig(view));
      return;
    }
    case "unbind": {
      const view = unbindBudgetSource(home, {
        source: parseBindingSource(values.source),
        configDir: values["config-dir"],
        codexHome: values["codex-home"],
      });
      print(view, () => sayConfig(view));
      return;
    }
    case "bindings": {
      const view = budgetConfig(home);
      print(view, () => sayConfig(view));
      return;
    }
    case "setup": {
      const options = {
        claudeAccount: values["claude-account"],
        codexAccount: values["codex-account"],
        claudeConfigDir: values["claude-config-dir"],
        codexHome: values["codex-home"],
        statusline: values["no-statusline"] !== true,
        watcher: values["no-watcher"] !== true,
        intervalMinutes: positiveNumber(values.interval, "--interval"),
        livePolling: values.live === true ? true : undefined,
      };
      const deps = { home, attemptLinker: attemptLinkerFor(home) };
      if (values.yes !== true) {
        const plan = planBudgetSetup(options, deps);
        refuseWithoutYes(plan, json);
        return;
      }
      const outcome = applyBudgetSetup(options, deps);
      print(outcome, () => sayOutcome(outcome));
      return;
    }
    case "unsetup": {
      const deps = { home };
      if (values.yes !== true) {
        refuseWithoutYes(planBudgetUnsetup(deps), json);
        return;
      }
      const outcome = applyBudgetUnsetup(deps);
      print(outcome, () => sayOutcome(outcome));
      return;
    }
    case "status": {
      const status = budgetCollectionStatus({ home });
      print(status, () => sayStatus(status));
      return;
    }
    case "live": {
      const [state] = args;
      if (state === undefined) {
        const polling = usagePollingStatus(home);
        print(polling, () => sayPolling(polling));
        return;
      }
      if (state !== "on" && state !== "off") throw new StapleError("validation", `budget live takes on or off; got "${state}".`);
      if (state === "on" && values.yes !== true) {
        const config = budgetConfig(home);
        if (config.livePolling) {
          print({ livePolling: true }, () => console.log("live poll  already on"));
          return;
        }
        const hosts = USAGE_POLLERS.filter((poller) => config.bindings.some((binding) => poller.isAvailable(binding))).map((poller) => `${poller.name} (${poller.host})`);
        throw new StapleError(
          "validation",
          `Refusing to turn live polling on without --yes. Nothing was changed. With it on, every collect (at most every 4 min per account) asks ${
            hosts.length > 0 ? hosts.join(" and ") : "each bound provider"
          } for the bound account's current usage, using the sign-in that tool already keeps on this computer: read when asked, sent only there, never stored or logged.${
            config.budgetCapture ? "" : " Budget capture is off, so nothing will be asked until it is on."
          } Re-run with --yes to turn it on.`,
          { reason: "consent_required", hosts },
        );
      }
      const view = setLivePolling(home, state === "on");
      print(view, () => console.log(`live poll  ${view.livePolling ? "on" : "off"}${view.livePolling && !view.budgetCapture ? " (capture is off, so nothing is asked yet)" : ""}`));
      return;
    }
    case "collect": {
      const native = values["native-only"];
      if (native !== undefined) {
        // Detached Stop delivery must never trigger live polling or a proxy refresh.
        if (native === "claude") collectClaudeTranscripts(home, { maxFiles: 4 });
        else if (native === "codex") collectCodexRollouts(home, { maxFiles: 4, attemptLinker: attemptLinkerFor(home) });
        else throw new StapleError("validation", "--native-only requires claude or codex.");
        return;
      }
      const quiet = values.quiet === true;
      settle(
        collectBudgetNow({ maxFiles: positiveNumber(values["max-files"], "--max-files") }, { home, attemptLinker: attemptLinkerFor(home) }).then((result) => {
          if (quiet) {
            // The watcher's own log lines are written by collect; stderr carries only failures.
            for (const error of result.errors) console.error(`budget collect: ${error.file}: ${error.message}`);
            for (const outcome of result.poll.outcomes) {
              if (outcome.outcome === "failed" && outcome.failure !== null) console.error(`budget collect: ${outcome.name} (${outcome.accountRef}): ${outcome.failure.message}`);
            }
            for (const hub of result.proxies.outcomes) {
              if (hub.outcome === "failed" && hub.message !== null) console.error(`budget collect: cliproxy ${hub.id}: ${hub.message}`);
            }
            return;
          }
          print(result, () => sayCollect(result));
        }),
        json,
      );
      return;
    }
    default:
      throw new StapleError("validation", `Unknown budget subcommand "${sub}". ${USAGE}`);
  }
}
