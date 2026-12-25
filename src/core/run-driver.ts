/**
 * `staple run drive`: the headless driver. It loops {@link RunStore.continue} in-process and,
 * for every `take`, launches a FRESH headless agent session on that ticket, waits for it,
 * and reports how it ended on the next `continue`. The tracker decides; the driver only
 * does what the answer says (design/runs.md, "run drive").
 *
 * ## Providers are rows
 *
 * {@link DRIVE_PROVIDERS} holds one row per agent CLI with a headless mode: the executable,
 * its arguments with `{placeholder}`s, how a model is chosen, and environment it must not
 * inherit. Adding a provider is a row. `custom` is a shell command template with the same
 * placeholders ({@link PLACEHOLDERS}), each substituted shell-quoted.
 *
 * ## One session, one process group
 *
 * A session is spawned detached, so it leads its own process group, and everything it
 * starts (tool shells, sub-agents) is signalled with it: TERM, then KILL after a grace. The
 * driver polls the run while the session works. A run that ENDS (somebody ran `run stop`,
 * or a budget ran out on the clock) kills the session; a run that is PAUSED lets the
 * session finish, since pausing is not stopping. A killed session's ticket is stated
 * `failed` with the reason, which releases the claim and ends its attempt, so the ticket
 * goes back to the queue instead of staying held by a session that no longer exists.
 *
 * ## Outcomes
 *
 *   killed by a stop         failed, `stopped_by_human: …` (or the stop reason)
 *   driver interrupted       nothing: the session is ended, the ticket stays held and
 *                            the next driver's continue hands it back (resumed)
 *   past --ticket-timeout    failed, `timed out after …`
 *   non-zero exit            failed, `session exited N`
 *   exit 0, still held       failed: the session ended without handing the ticket on
 *   exit 0, no review        failed, `no_review`: the brief's review comment is missing
 *   exit 0, no checkpoint    failed, `no_worklog`: no complete worklog from this session
 *   exit 0, on a flow        the two above are not asked: the flow's gates were, as the
 *                            outcome that handed it on was recorded (`flow-guard.ts`). One
 *                            handed on by a status past its flow is failed, `past_flow`
 *   exit 0, on a flow, held  nothing stated, when an outcome took the ticket to a stage whose
 *                            review has to come from another session: this one is done with
 *                            it, and the next continue hands it to a fresh one (resumed)
 *   exit 0, handed on        nothing stated: the tracker reads the ended attempt or the
 *                            status (review or done is done) and records it
 *   master or main moved     failed, `touched_main_line: …`, and the run is stopped; only
 *                            reported when the session recorded, as the ticket's flow has its
 *                            agent do, that it landed the work there (`landsByFlow`)
 *
 * ## Nothing outlives its session
 *
 * When the leader exits, whatever it left running in its group (a background `sleep &`,
 * a dev server) is signalled too. A driver killed outright (`kill -9`) cannot do that, so
 * the next driver to attach to the run ends the group its `driver.json` names before it
 * resumes the ticket: one session per ticket, never two. A second Ctrl-C (or SIGTERM)
 * skips the grace and KILLs the session at once.
 *
 * ## A live session keeps its claim live
 *
 * The take checks the ticket out to the run's actor, which opens its worker attempt. While
 * the session's process is alive the driver records a heartbeat on that attempt
 * (`staple attempt heartbeat`, design/execution-telemetry.md "Heartbeat") on the poll tick
 * it already has, at most once per tick and no more often than every
 * {@link ATTEMPT_HEARTBEAT_MS}: a session that reads and thinks for an hour without writing
 * still reads as live, and `checkout --steal-if-stale` refuses to take it. Once the process
 * exits the heartbeats stop, so a ticket left held by a dead session goes quiet on its own.
 * A heartbeat never fails the driver. A refusal because the actor no longer holds an open
 * attempt (the session handed the ticket on, released it, or lost it to a steal) is the
 * claim leaving the session's hands, and is skipped in silence; any other refusal is
 * reported once per session (`attempt_heartbeat_failed`) and the session goes on.
 *
 * The heartbeat also answers what overlap detection sees: another live ticket changing the
 * same files (`overlap_warning`), or a person's Defer asking the session to release its ticket
 * at the next handoff (`release_requested`). Each is reported once per session and is advice
 * only: the driver never kills or interrupts a live session over an overlap.
 *
 * ## No git
 *
 * The driver spawns exactly one kind of process, the provider's session, and runs no
 * version control of its own. The brief (`run-brief.ts`) tells the session to leave its
 * work on a branch and never to land it on the main line.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { reviewedSince } from "./flow-evidence.js";
import { flowSettles } from "./flow-guard.js";
import { landsByFlow, landsTooEarly, stageOf } from "./flow-stage-block.js";
import { mainLineGuardGap, mainLineMove, mainLineMoves, mainLineSnapshot, type MainLineSnapshot } from "./main-line-guard.js";
import { acquireDriverLock, clearDriver, ensureRunDirectory, groupAlive, readDriver, writeDriver, type DriverRecord } from "./run-attachment.js";
import { buildBrief, type DriveFinish } from "./run-brief.js";
import { checkpointedSince, worklogReminder } from "./run-worklog.js";
import type { ContinueAnswer, RunStore, RunTicketOutcome } from "./run-store.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, nowIso } from "./types.js";

/** The least time between two heartbeats on a session's attempt, whatever `--poll` is. */
export const ATTEMPT_HEARTBEAT_MS = 10_000;

/** A headless agent CLI, as data. */
export interface DriveProvider {
  /** The executable, looked up on PATH. */
  file: string;
  /** Its arguments; each `{placeholder}` is replaced by its value, unquoted (no shell). */
  args: readonly string[];
  /** Appended when `--model` is given. */
  modelArgs: readonly string[];
  /** Appended only with `--full-access`: the CLI's own "ask nobody, allow everything" switch. */
  fullAccessArgs: readonly string[];
  /** Variables the session must not inherit. */
  unsetEnv: readonly string[];
  /** One line for `run drive --help`. */
  summary: string;
}

/**
 * The built-in providers. Each runs one prompt to completion headless, and by default
 * with NO permission flag of its own: a session gets exactly what that CLI is configured
 * to allow (Claude Code's settings files, Codex's config.toml), the same as any session
 * you would open there yourself. The driver never widens that on its own. A session that
 * needs a permission it does not have ends without handing its ticket on, which is
 * recorded failed, and two in a row stop the run. `--full-access` appends each row's
 * `fullAccessArgs` for one run, when a person asks for it.
 */
export const DRIVE_PROVIDERS: Readonly<Record<string, DriveProvider>> = {
  claude: {
    file: "claude",
    args: ["-p", "{brief}", "--output-format", "json", "--no-session-persistence"],
    modelArgs: ["--model", "{model}"],
    fullAccessArgs: ["--permission-mode", "bypassPermissions"],
    // Set inside a Claude Code session; a nested headless session must start as its own.
    unsetEnv: ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"],
    summary: "claude -p <brief> --output-format json (permissions: your Claude Code settings)",
  },
  codex: {
    file: "codex",
    args: ["exec", "--color", "never", "-C", "{workspace}", "{brief}"],
    modelArgs: ["-m", "{model}"],
    // Codex's workspace-write sandbox keeps .git read-only, so only full access can branch.
    fullAccessArgs: ["--dangerously-bypass-approvals-and-sandbox"],
    unsetEnv: [],
    summary: "codex exec -C <workspace> <brief> (permissions: your Codex config)",
  },
};

/** The placeholders a provider row or a `--command` template may use. */
export const PLACEHOLDERS = ["ref", "title", "brief", "brief_file", "workspace", "db", "run", "actor", "model", "log_dir"] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type PlaceholderValues = Record<Placeholder, string>;

/** What the driver runs for one session. */
export interface SessionCommand {
  file: string;
  args: string[];
  /** A copy-pasteable shell line for the same command (the brief as `"$(cat <brief_file>)"`). */
  display: string;
  unsetEnv: readonly string[];
}

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_\-./:=@%+,]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function substitute(template: string, values: PlaceholderValues, quote: (value: string) => string): string {
  return template.replace(/\{([a-z_]+)\}/g, (whole, name: string) =>
    (PLACEHOLDERS as readonly string[]).includes(name) ? quote(values[name as Placeholder]) : whole,
  );
}

/**
 * The command for one session: a provider row with its placeholders filled, or a custom
 * template run by `/bin/sh -c` with every value shell-quoted.
 */
export function sessionCommand(
  agent: string,
  template: string | null,
  values: PlaceholderValues,
  options: { fullAccess?: boolean } = {},
): SessionCommand {
  const briefShown = { ...values, brief: `$(cat ${shellQuote(values.brief_file)})` };
  if (agent === "custom") {
    if (template === null || template.trim() === "") throw new StapleError("validation", "--agent custom needs --command \"<template>\".");
    if (options.fullAccess === true) {
      throw new StapleError("validation", "--full-access applies to the built-in providers; a --command template states its own permissions.");
    }
    const line = substitute(template, values, shellQuote);
    const shown = substitute(template, briefShown, (value) => (value === briefShown.brief ? `"${value}"` : shellQuote(value)));
    return { file: "/bin/sh", args: ["-c", line], display: shown, unsetEnv: [] };
  }
  const provider = DRIVE_PROVIDERS[agent];
  if (provider === undefined) {
    throw new StapleError("validation", `Unknown --agent "${agent}". Use ${[...Object.keys(DRIVE_PROVIDERS), "custom"].join(", ")}.`);
  }
  if (template !== null) throw new StapleError("validation", `--command applies to --agent custom only, not "${agent}".`);
  const raw = [
    ...provider.args,
    ...(options.fullAccess === true ? provider.fullAccessArgs : []),
    ...(values.model === "" ? [] : provider.modelArgs),
  ];
  const args = raw.map((arg) => substitute(arg, values, (value) => value));
  const shown = raw.map((arg) => (arg === "{brief}" ? `"${briefShown.brief}"` : shellQuote(substitute(arg, values, (value) => value))));
  return { file: provider.file, args, display: [provider.file, ...shown].join(" "), unsetEnv: provider.unsetEnv };
}

/** How one session ended. */
export interface SessionResult {
  ended: "exited" | "timeout" | "stopped" | "interrupted";
  exitCode: number | null;
  signal: string | null;
  seconds: number;
  /** For `stopped`: the reason the run ended with. */
  stopReason: string | null;
}

/** What the driver reports as it goes: one JSON line each under `--json`. */
export type DriveEvent =
  | { event: "attached"; runId: string; pid: number; host: string; agent: string; logDir: string }
  | { event: "stale_session_forgotten"; pid: number; ticket: string | null; driverPid: number }
  | { event: "main_line_unguarded"; reason: string }
  /** `byFlow`: the ticket's flow has its agent land the work, so it is reported and nothing stops. */
  | { event: "main_line_moved"; ref: string; moves: string[]; byFlow?: true }
  | { event: "take"; ref: string; title: string; resumed: boolean; why: string; recorded: ContinueAnswer["recorded"] }
  | { event: "session_started"; ref: string; pid: number; command: string; brief: string; stdout: string; stderr: string }
  | { event: "attempt_heartbeat_failed"; ref: string; message: string }
  /**
   * Advisory, read off the session's heartbeat: another live ticket changes the same files. Said
   * once per pair and file set per session; the session goes on.
   */
  | { event: "overlap_warning"; ref: string; overlaps: Array<{ pairKey: string; otherRef: string; otherWorkspace: string; otherAgent: string | null; files: string[] }> }
  /** A person deferred the session's ticket for an overlap: release it at the next handoff. Said once per request; never ends the session. */
  | { event: "release_requested"; ref: string; otherIdentifier: string; by: string; message: string }
  | { event: "session_ended"; ref: string; ended: SessionResult["ended"]; exitCode: number | null; signal: string | null; seconds: number; outcome: RunTicketOutcome | null; reason: string | null; /** The stage a fresh session takes the ticket on at. */ nextSession?: string }
  | { event: "wait"; reason: string; message: string; retryAfterSeconds: number; recorded: ContinueAnswer["recorded"] }
  | { event: "stop"; reason: string; message: string; detail: Record<string, unknown>; recorded: ContinueAnswer["recorded"] };

export interface DriveOptions {
  store: WorkspaceStore;
  runs: RunStore;
  dbFile: string;
  runId: string;
  agent: string;
  command: string | null;
  model: string | null;
  /** Append each provider's full-access switch (`--full-access`); off by default. */
  fullAccess: boolean;
  finish: DriveFinish;
  cwd: string;
  instructions: string | null;
  /** Kill a session after this long; null for no limit. */
  ticketTimeoutMs: number | null;
  /** Overrides the answer's retryAfterSeconds on a wait. */
  retryAfterSeconds: number | null;
  /** How often the run is read (and the heartbeat written) while a session works or the driver waits. */
  pollMs: number;
  /** The least time between two heartbeats on the session's attempt ({@link ATTEMPT_HEARTBEAT_MS}). */
  attemptHeartbeatMs?: number;
  /** Between TERM and KILL. */
  killGraceMs: number;
  /** The environment sessions inherit, before the driver's own variables. */
  env: NodeJS.ProcessEnv;
  /** Aborted when the driver itself is interrupted (SIGINT, SIGTERM). */
  signal?: AbortSignal;
  /** Aborted on a second interruption: KILL the session now, no grace. */
  force?: AbortSignal;
  /**
   * A dead driver's session group is still running: go on without ending it (the person
   * checked it is not the session, or ended it). Without this the driver refuses.
   */
  forgetStaleSession?: boolean;
  report: (event: DriveEvent) => void;
}

export interface DriveResult {
  /** The last answer: always a stop, unless the driver was interrupted. */
  answer: ContinueAnswer;
  interrupted: boolean;
  sessions: number;
}

/**
 * Refuse a second driver on a run that has one alive on this host: two drivers would
 * each take tickets and launch sessions into the same checkout.
 */
export function assertNoLiveDriver(dbFile: string, runId: string): void {
  const driver = readDriver(dbFile, runId);
  if (driver !== null && driver.alive === true && driver.pid !== process.pid) {
    throw new StapleError("conflict", `Run ${runId} already has a driver: pid ${driver.pid} on ${driver.host}, heartbeat ${driver.heartbeatAt}. Stop it first (staple run stop ${runId}).`, {
      runId,
      driver,
    });
  }
}

/**
 * Drive a run until `continue` answers `stop`. Resolves with the stop answer; rejects only
 * on a driver error (the store refusing, the provider not found on PATH, the disk).
 */
export async function drive(options: DriveOptions): Promise<DriveResult> {
  const { dbFile, runId } = options;
  const lock = acquireDriverLock(dbFile, runId);
  if ("heldBy" in lock) {
    throw new StapleError("conflict", `Run ${runId} already has a driver: pid ${lock.heldBy.pid} on ${lock.heldBy.host}. Stop it first (staple run stop ${runId}).`, {
      runId,
      driver: lock.heldBy,
    });
  }
  try {
    assertNoLiveDriver(dbFile, runId);
    checkStaleSession(options);
    return await driveLocked(options);
  } finally {
    lock.release();
  }
}

/**
 * A driver that died without cleaning up (`kill -9`, a crash) leaves `driver.json` behind,
 * naming the session it was running. That session's process group may still be working the
 * ticket, and resuming would start a second session on it.
 *
 * The driver does NOT end that group itself. All it has is a process-group id, and ids are
 * reused: once the old session is gone, the same number can lead an unrelated process, and
 * ending it would kill a stranger. Proving the group is still the session needs the
 * process's start time or environment, which on macOS only another process (`ps`) can read,
 * and a check that spawns a process to decide whether to kill one is a race of its own. So
 * it refuses, naming the group, the ticket and when the session started, and a person
 * decides: end the group if it is the session, or pass `--forget-stale-session` to go on
 * without touching it.
 */
function checkStaleSession(options: DriveOptions): void {
  const stale = readDriver(options.dbFile, options.runId);
  if (stale === null || stale.sessionPid === null || stale.host !== hostname() || stale.alive === true) return;
  if (!groupAlive(stale.sessionPid)) return;
  if (options.forgetStaleSession === true) {
    options.report({ event: "stale_session_forgotten", pid: stale.sessionPid, ticket: stale.ticket, driverPid: stale.pid });
    return;
  }
  const pgid = stale.sessionPid;
  throw new StapleError(
    "conflict",
    `A driver of run ${options.runId} (pid ${stale.pid}) died while its session was running as process group ${pgid}` +
      `${stale.ticket ? ` on ${stale.ticket}` : ""}${stale.sessionStartedAt ? `, started ${stale.sessionStartedAt}` : ""}, and a process group ${pgid} is still running. ` +
      `It may be that session, or the number may now belong to another process: check it (ps -o pid,lstart,command -g ${pgid}). ` +
      `If it is the session, end it (kill -TERM -${pgid}) and drive again; if it is not, drive again with --forget-stale-session. ` +
      "staple run drive does not kill a process it cannot prove is its own.",
    { runId: options.runId, pgid, ticket: stale.ticket, driverPid: stale.pid, sessionStartedAt: stale.sessionStartedAt ?? null },
  );
}

async function driveLocked(options: DriveOptions): Promise<DriveResult> {
  const { runs, store, dbFile, runId } = options;
  const logDir = ensureRunDirectory(dbFile, runId);
  const record: DriverRecord = {
    pid: process.pid,
    host: hostname(),
    agent: options.agent,
    startedAt: nowIso(),
    heartbeatAt: nowIso(),
    ticket: null,
    sessionPid: null,
    sessionStartedAt: null,
    logDir,
  };
  const beat = (change: Partial<DriverRecord> = {}): void => {
    Object.assign(record, change, { heartbeatAt: nowIso() });
    writeDriver(dbFile, runId, record);
  };
  beat();
  options.report({ event: "attached", runId, pid: record.pid, host: record.host, agent: options.agent, logDir });
  // Said once, at attach: every session of this driver runs unguarded.
  const unguarded = mainLineGuardGap(options.cwd);
  if (unguarded !== null) options.report({ event: "main_line_unguarded", reason: unguarded });

  let sessions = 0;
  let stated: SessionOutcome = {};
  try {
    for (;;) {
      const answer = runs.continue({ run: runId, outcome: stated.outcome, reason: stated.reason ?? null });
      stated = {};
      if (answer.action === "stop") {
        options.report({ event: "stop", reason: answer.reason, message: answer.message, detail: answer.detail, recorded: answer.recorded });
        return { answer, interrupted: false, sessions };
      }
      if (options.signal?.aborted) return { answer, interrupted: true, sessions };
      if (answer.action === "wait") {
        const seconds = options.retryAfterSeconds ?? answer.retryAfterSeconds;
        options.report({ event: "wait", reason: answer.reason, message: answer.message, retryAfterSeconds: seconds, recorded: answer.recorded });
        await waitWhileLive(options, seconds * 1000, beat);
        if (options.signal?.aborted) return { answer, interrupted: true, sessions };
        continue;
      }

      options.report({ event: "take", ref: answer.ref, title: answer.title, resumed: answer.resumed, why: answer.why, recorded: answer.recorded });
      sessions += 1;
      const seq = answer.run.tickets.at(-1)?.seq ?? sessions;
      // The millisecond instant (and collision suffix if two sessions start in the same ms)
      // makes each session's files its own, across drivers resuming the same ticket.
      const stamp = nowIso().replace(/[-:.]/g, "");
      const baseStem = join(logDir, `${String(seq).padStart(3, "0")}-${answer.ref}-${stamp}`);
      let stem = baseStem;
      for (let n = 2; existsSync(`${stem}.brief.md`); n += 1) stem = `${baseStem}_${n}`;
      const values: PlaceholderValues = {
        ref: answer.ref,
        title: answer.title,
        brief: buildBrief({
          ref: answer.ref,
          title: answer.title,
          workspace: options.cwd,
          db: dbFile,
          runId,
          actor: answer.run.actor,
          finish: options.finish,
          instructions: options.instructions,
          goal: answer.goal,
          followUp: answer.followUp,
          goalCheck: answer.run.goal?.children.some((child) => child.identifier === answer.ref && child.purpose === "goal_check") ?? false,
          resumed: answer.resumed,
          ticketInstructions: answer.instructions,
          instructionsChanged: answer.instructionsChanged,
          instructionsFile: `${stem}.instructions.json`,
          planSteps: answer.planSteps,
          coordination: answer.coordination,
          onFlow: stageOf(answer),
        }),
        brief_file: `${stem}.brief.md`,
        workspace: options.cwd,
        db: dbFile,
        run: runId,
        actor: answer.run.actor,
        model: options.model ?? "",
        log_dir: logDir,
      };
      writeFileSync(values.brief_file, values.brief);
      writeFileSync(`${stem}.instructions.json`, `${JSON.stringify({ ref: answer.ref, runId, instructions: answer.instructions, instructionsChanged: answer.instructionsChanged }, null, 2)}\n`);
      const command = sessionCommand(options.agent, options.command, values, { fullAccess: options.fullAccess });
      const env: NodeJS.ProcessEnv = {
        ...options.env,
        STAPLE_AGENT: answer.run.actor,
        STAPLE_DB: dbFile,
        STAPLE_RUN: runId,
        STAPLE_RUN_TICKET: answer.ref,
        STAPLE_RUN_INSTRUCTIONS: `${stem}.instructions.json`,
      };
      for (const name of command.unsetEnv) delete env[name];
      // A person's Labs override is for the process they started, never an agent session's.
      delete env.STAPLE_LABS;

      const sessionStartedAt = nowIso();
      const mainLineBefore = mainLineSnapshot(options.cwd);
      const mainLine = watchMainLine(options, answer.issueId, mainLineBefore, sessionStartedAt);
      const heartbeat = attemptHeartbeat(options, answer.ref, answer.run.actor);
      const result = await runSession(
        options,
        command,
        env,
        { stdout: `${stem}.stdout.log`, stderr: `${stem}.stderr.log`, ref: answer.ref, brief: values.brief_file },
        beat,
        () => {
          try {
            mainLine.look();
          } catch {
            // A ref file can go as it is read (git packs them). The next poll looks again.
          }
          heartbeat();
        },
      );
      const moves = mainLineMoves(mainLineBefore, mainLineSnapshot(options.cwd));
      const byFlow = moves.length > 0 && mainLine.byFlow();
      if (byFlow) options.report({ event: "main_line_moved", ref: answer.ref, moves, byFlow });
      if (moves.length > 0 && !byFlow) {
        const why = `touched_main_line: the session on ${answer.ref} moved ${moves.join(", ")}`;
        stated = { outcome: "failed", reason: why };
        options.report({ event: "main_line_moved", ref: answer.ref, moves });
        // Its own stop reason; the stop also fails and releases the ticket if the session left it held.
        runs.stop(runId, "staple run drive", `${why}. Nothing more runs until a person looks.`, "touched_main_line", { ticket: answer.ref, moves });
      } else {
        stated = outcomeOf(store, answer.run.actor, answer.ref, result, options.ticketTimeoutMs, sessionStartedAt);
      }
      options.report({
        event: "session_ended",
        ref: answer.ref,
        ended: result.ended,
        exitCode: result.exitCode,
        signal: result.signal,
        seconds: result.seconds,
        outcome: stated.outcome ?? null,
        reason: stated.reason ?? null,
        ...(stated.nextSession ? { nextSession: stated.nextSession } : {}),
      });
      beat({ ticket: null, sessionPid: null, sessionStartedAt: null });
      // Nothing is recorded: the ticket stays held, and the next driver's continue hands it back
      // (resumed). Unless a failure is already known (the session moved the main line): that
      // one is sent now, or it would be lost with this process and the ticket held for ever.
      if (result.ended === "interrupted") {
        if (stated.outcome !== undefined) runs.continue({ run: runId, outcome: stated.outcome, reason: stated.reason ?? null });
        return { answer, interrupted: true, sessions };
      }
    }
  } finally {
    clearDriver(dbFile, runId);
  }
}

/**
 * What the main line does while a session works, looked at on every poll: a move is judged by where
 * the ticket was as it was seen, and again by what the session recorded in the end.
 */
function watchMainLine({ store, cwd }: DriveOptions, issueId: string, before: MainLineSnapshot | null, since: string): { look: () => void; byFlow: () => boolean } {
  let seen = before;
  let early = false;
  const look = (): void => {
    const now = mainLineSnapshot(cwd);
    if (mainLineMoves(seen, now).length > 0) early ||= landsTooEarly(store, issueId, since);
    seen = now;
  };
  return {
    look,
    byFlow: () => {
      look();
      const move = mainLineMove(cwd, before, seen);
      return !early && move !== null && landsByFlow(store, issueId, since, move);
    },
  };
}

interface SessionOutcome {
  outcome?: RunTicketOutcome;
  reason?: string;
  nextSession?: string;
}

/**
 * What the next `continue` states about the session's ticket. Nothing, when the session
 * exited cleanly and the ticket left its hands: the tracker reads that off the attempt or
 * the status.
 */
function outcomeOf(
  store: WorkspaceStore,
  actor: string,
  ref: string,
  result: SessionResult,
  timeoutMs: number | null,
  sessionStartedAt: string,
): SessionOutcome {
  if (result.ended === "stopped") return { outcome: "failed", reason: `${result.stopReason ?? "stopped_by_human"}: the driver ended the session after ${result.seconds}s` };
  if (result.ended === "interrupted") return {};
  if (result.ended === "timeout") return { outcome: "failed", reason: `timed out: the session ran past ${Math.round((timeoutMs ?? 0) / 1000)}s and was ended` };
  if (result.exitCode !== 0) {
    return { outcome: "failed", reason: `session exited ${result.exitCode ?? `on ${result.signal ?? "a signal"}`}` };
  }
  const issue = store.getIssue(ref);
  const flow = flowSettles(store, issue.id, actor, sessionStartedAt);
  if (issue.checkoutAgent === actor && store.isActiveStatus(issue.status)) {
    if (flow?.nextSession) return { nextSession: flow.nextSession };
    return { outcome: "failed", reason: `session exited 0 but left ${ref} ${issue.status} and still held${flow === null ? "" : `. Its flow goes on by an outcome: ${flow.record.trim().replaceAll(/\n\s*/g, "; ")}`}` };
  }
  // Handed on by an outcome of its flow, whose gates asked for the review and the worklog it wants.
  if (flow !== null) return flow.past === null ? {} : { outcome: "failed", reason: `past_flow: ${flow.past}` };
  /**
   * The brief's review step is checked before the checkpoint: a session that
   * handed its ticket on without recording its review (`review: ...`) did not finish the
   * job it was given, whatever state it left the ticket in. Green gates are not evidence.
   */
  // Anyone's: the brief lets the session hand the review to a separate reviewer.
  if (!reviewedSince(store.db, issue.id, sessionStartedAt)) {
    return { outcome: "failed", reason: `no_review: the session handed ${ref} on without a recorded review (staple flow review) or a "review: ..." comment` };
  }
  if (!checkpointedSince(store, issue.id, sessionStartedAt)) {
    return { outcome: "failed", reason: `no_worklog: ${worklogReminder(ref)}` };
  }
  return {};
}

/**
 * The heartbeat on the attempt of the ticket a session works, for the session's poll tick:
 * sent when {@link DriveOptions.attemptHeartbeatMs} has passed since the last one. The
 * worker lane is named, so an actor that also coordinates the ticket from the orchestrator
 * lane is not refused for holding one of each.
 */
function attemptHeartbeat(options: DriveOptions, ref: string, actor: string): () => void {
  const everyMs = options.attemptHeartbeatMs ?? ATTEMPT_HEARTBEAT_MS;
  let last = -Infinity;
  const reported = new Set<string>();
  // Coordination feedback the heartbeat carries, each said once per session. Never a reason to end it.
  const told = new Set<string>();
  return () => {
    if (Date.now() - last < everyMs) return;
    last = Date.now();
    try {
      const beat = options.store.recordAttemptEvent(ref, "heartbeat", actor, { role: "worker" });
      const fresh = (beat.overlapWarnings ?? []).filter((pair) => !told.has(`overlap:${pair.pairKey}`));
      if (fresh.length > 0) {
        for (const pair of fresh) told.add(`overlap:${pair.pairKey}`);
        options.report({
          event: "overlap_warning",
          ref,
          overlaps: fresh.map((pair) => ({ pairKey: pair.pairKey, otherRef: pair.other.identifier, otherWorkspace: pair.other.workspace, otherAgent: pair.other.checkoutAgent, files: pair.files })),
        });
      }
      const release = beat.releaseRequested;
      if (release && !told.has(`release:${release.otherWorkspace}:${release.otherIdentifier}:${release.at}`)) {
        told.add(`release:${release.otherWorkspace}:${release.otherIdentifier}:${release.at}`);
        options.report({ event: "release_requested", ref, otherIdentifier: release.otherIdentifier, by: release.by, message: release.message });
      }
    } catch (error) {
      // Not the session's to keep live any more: it handed the ticket on, released it, or lost it.
      if (error instanceof StapleError && error.code === "conflict") return;
      const message = error instanceof Error ? error.message : String(error);
      if (reported.has(message)) return;
      reported.add(message);
      options.report({ event: "attempt_heartbeat_failed", ref, message });
    }
  };
}

/** Sleep up to `ms`, reading the run each poll: an ended run cuts the wait short (the next continue says why). */
async function waitWhileLive(options: DriveOptions, ms: number, beat: () => void): Promise<void> {
  const until = Date.now() + ms;
  // At least one real sleep per wait, whatever the numbers say: a wait never spins.
  do {
    if (options.signal?.aborted || !isLive(options.runs, options.runId)) return;
    await sleep(Math.max(10, Math.min(options.pollMs, until - Date.now())), options.signal);
    beat();
  } while (Date.now() < until);
}

function isLive(runs: RunStore, runId: string): boolean {
  const state = runs.get(runId).state;
  return state === "active" || state === "paused";
}

/**
 * `unref`: for a sleep raced against the session's exit, which must not hold the process
 * open for the rest of its timer once the race is decided. A sleep that IS the wait keeps
 * its reference, or the process would exit in the middle of it.
 */
function sleep(ms: number, signal?: AbortSignal, unref = false): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    if (unref) timer.unref();
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Run one session to its end: spawned detached (its own process group) with stdout and
 * stderr to the run's log files, the run polled every `pollMs`. An ended run, the ticket
 * timeout or the driver's own interruption kills the whole group.
 */
async function runSession(
  options: DriveOptions,
  command: SessionCommand,
  env: NodeJS.ProcessEnv,
  files: { stdout: string; stderr: string; ref: string; brief: string },
  beat: (change?: Partial<DriverRecord>) => void,
  heartbeat: () => void,
): Promise<SessionResult> {
  const out = openSync(files.stdout, "a");
  const err = openSync(files.stderr, "a");
  const started = Date.now();
  let child;
  try {
    child = spawn(command.file, command.args, { cwd: options.cwd, env, detached: true, stdio: ["ignore", out, err] });
  } finally {
    closeSync(out);
    closeSync(err);
  }
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  // A missing executable is a driver error, not a failed ticket: nothing ran.
  const spawned = await Promise.race([exited.then(() => "exited" as const), new Promise<"spawned">((resolve) => child.once("spawn", () => resolve("spawned")))]).catch(
    (error: NodeJS.ErrnoException) => {
      throw new StapleError("validation", `Could not start the ${options.agent} session (${command.file}): ${error.message}.`, { command: command.display });
    },
  );
  const pid = child.pid!;
  let ended: SessionResult["ended"] = "exited";
  let stopReason: string | null = null;
  let finished: { code: number | null; signal: string | null } | null = null;
  void exited.then((value) => (finished = value), () => undefined);
  try {
    options.report({ event: "session_started", ref: files.ref, pid, command: command.display, brief: files.brief, stdout: files.stdout, stderr: files.stderr });
    beat({ ticket: files.ref, sessionPid: pid, sessionStartedAt: nowIso() });
    if (spawned !== "exited") {
      // A resumed ticket may have been quiet for a while: its first beat is at once.
      heartbeat();
      while (finished === null) {
        await Promise.race([exited, sleep(options.pollMs, options.signal, true)]).catch(() => undefined);
        if (finished !== null) break;
        beat();
        if (options.signal?.aborted) ended = "interrupted";
        else if (options.ticketTimeoutMs !== null && Date.now() - started >= options.ticketTimeoutMs) ended = "timeout";
        else {
          const run = options.runs.get(options.runId);
          if (run.state !== "active" && run.state !== "paused") {
            ended = "stopped";
            stopReason = run.stop?.reason ?? null;
          }
        }
        if (ended !== "exited") {
          await endGroup(pid, options.killGraceMs, options.force);
          break;
        }
        heartbeat();
      }
    }
  } catch (error) {
    // The driver is failing (driver.json unwritable, the store refusing a read): end the
    // session before the error reaches the caller, whose finally deletes driver.json. Once
    // that file is gone no later driver can find the group, so a session left running here
    // would be an orphan nothing names.
    await endGroup(pid, options.killGraceMs, options.force);
    throw error;
  }
  const result = await exited;
  // The leader is gone; anything it left running in its group goes with it.
  await endGroup(pid, options.killGraceMs, options.force);
  return { ended, exitCode: result.code, signal: result.signal, seconds: Math.round((Date.now() - started) / 1000), stopReason };
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    /* the group is already gone */
  }
}

/**
 * End a session's process group: TERM, wait for the whole group to empty for up to the
 * grace (or until forced), then KILL what is left. Nothing to do when it is empty.
 *
 * The wait is on the group, never on the leader alone. The leader may be a wrapper and
 * not the agent: a `custom` template runs under `/bin/sh -c`, and dash (`/bin/sh` on
 * Debian and Ubuntu) forks the command where bash execs it. TERM ends that shell at once,
 * so a wait on the leader would KILL the agent the instant its shell died, with no grace.
 */
async function endGroup(pgid: number, graceMs: number, force?: AbortSignal): Promise<void> {
  if (!groupAlive(pgid)) return;
  signalGroup(pgid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  // Referenced timers: once the leader has exited, nothing else keeps this process alive.
  while (groupAlive(pgid) && Date.now() < deadline && !force?.aborted) await sleep(50, force);
  if (groupAlive(pgid)) signalGroup(pgid, "SIGKILL");
}
