/**
 * `staple run drive`: the headless driver (`src/core/run-driver.ts`, design/runs.md).
 *
 *   run drive [--run <id> | --scope <queue|follow-ups|ref> [start options]] --agent <claude|codex|custom>
 *             [--command "<template>"] [--model M] [--full-access] [--finish in_review|done]
 *             [--ticket-timeout D] [--retry-after S] [--poll S] [--instructions <file>]
 *             [--cwd <dir>] [--worker-cwd <dir> ...] [--forget-stale-session] [--dry-run]
 *
 * The one async verb of `staple run`: it lives for as long as the run, so its failures are
 * reported by `settle()` rather than the synchronous top-level catch. It has no MCP twin:
 * an MCP call answers and returns, and a driver is a process that owns child sessions for
 * hours. `run_status` shows an attached driver, and `stop_run` stops it.
 */
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import type { FollowUpRunPolicy } from "../core/follow-ups.js";
import { parseArgs } from "node:util";
import { worktreeDirectory } from "../core/main-line-guard.js";
import { readInputFile } from "../core/input-file.js";
import { DRIVE_PROVIDERS, PLACEHOLDERS, type DriveEvent, assertNoLiveDriver, drive, sessionCommand } from "../core/run-driver.js";
import { runInstructionKey, withRunInstructions } from "../core/instructions.js";
import { stageBlock } from "../core/flow-stage-block.js";
import { buildBrief, type DriveFinish } from "../core/run-brief.js";
import { runDirectory } from "../core/run-attachment.js";
import type { Run } from "../core/run-store.js";
import { parseRelativeSeconds } from "../core/telemetry/formats.js";
import { resolveWorkspace } from "../core/workspace.js";
import { StapleError } from "../core/types.js";
import { settle } from "./cloud.js";
import { percentOption, positiveInteger } from "./run.js";

export const DRIVE_HELP = `staple run drive — work a run headless: a FRESH agent session per ticket.

  run drive [--run <id> | (--scope <queue|follow-ups|ref> | --milestone <ref>) [--started-by W] [--max-tickets N] [--until T] [--ceiling P [--ceiling-account A]]
            [--gate-owner W] [--goal-cap N] [--followups park|drain_high|drain_all] [--followup-cap N]] --agent <${[...Object.keys(DRIVE_PROVIDERS), "custom"].join("|")}> [--command "<template>"] [--model M]
            [--full-access] [--finish in_review|done] [--ticket-timeout D] [--retry-after S] [--poll S]
            [--instructions F] [--cwd DIR] [--forget-stale-session] [--dry-run] [--json]

Loops "run continue" in this process. On take, it writes a brief for the ticket
and launches one headless session with it, waits for the session, and states
how it ended on the next continue; on wait it sleeps and asks again; on stop it
prints the reason and exits 0. Non-zero only for a driver error.

  --run <id>          drive this run; else --scope starts one (with the start
                      options of "run start"); else your one live run
  --agent A           ${Object.entries(DRIVE_PROVIDERS)
    .map(([name, row]) => `${name}: ${row.summary}`)
    .join("\n                      ")}
                      custom: --command, run by /bin/sh with placeholders
                      ${PLACEHOLDERS.map((name) => `{${name}}`).join(" ")}
                      substituted shell-quoted
  --model M           the provider's model flag (e.g. haiku); {model} in a template
  --full-access       give sessions the provider's allow-everything switch for
                      this run (claude: --permission-mode bypassPermissions;
                      codex: --dangerously-bypass-approvals-and-sandbox). Off by
                      default: sessions get what the provider is configured to
                      allow, as any session you open there would
  --finish F          where the brief tells a session to move its ticket:
                      in_review (default; a person closes it) or done
  --ticket-timeout D  end a session after D (90m, 2h); the ticket fails
  --retry-after S     seconds to sleep on a wait, above 0 (default: the answer's)
  --poll S            seconds between reads of the run while a session works (5);
                      on the same tick, at most every 10s, the session's attempt
                      gets a heartbeat, so a live session's claim never reads as
                      stale; it stops when the session's process exits
  --instructions F    with --scope: the run's own instructions, stored on the run it
                      starts and handed to every ticket like any instruction
                      document (keyed by the file name). With --run: appended to
                      every brief this driver writes, and nowhere else
  --cwd DIR           where sessions run (default: the workspace's directory)
  --worker-cwd DIR    add a separate checkout for another worker on this epic
                      (repeat for more). Only ready tickets launch sessions.
                      Requires --scope, excludes queue, goals and --max-tickets.
  --dry-run           start nothing, claim nothing: print the command and the
                      brief the next ticket would get
  --forget-stale-session
                      a driver that died left its session's process group
                      running: go on without ending it. Without this the
                      driver refuses, naming the group; it never kills a
                      process it cannot prove is its own (pids are reused)

Each session runs in its own process group with STAPLE_AGENT (the run's actor),
STAPLE_DB (this workspace) and STAPLE_RUN set, and logs to
<.staple>/runs/<run-id>/ (git-ignored), printed at start. "staple run stop"
from anywhere ends the session within one poll: its ticket is recorded failed
(stopped_by_human) and released, and the driver exits. A pause lets the
session finish and then waits. Outcome: exit 0 with the ticket moved on is
read by the tracker (review or done counts as done); a non-zero exit, a
timeout, exit 0 with the ticket still held, or a ticket handed on without
its "review: ..." comment (no_review) is failed, with the reason. A ticket on
a flow is moved on by its outcomes instead: one that takes it to a review
another session has to do ends the session, and a fresh one gets it next.

The driver lands nothing on master and runs no version control itself; the
brief tells each session to leave its work on a branch (autopilot/<ref>, each
off the last: a stack) for a person to take in.

  --json              one JSON object per line: attached, take, session_started,
                      attempt_heartbeat_failed, session_ended, wait, stop`;

function seconds(raw: string | undefined, flag: string): number | null {
  if (raw === undefined) return null;
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value) || value < 0) throw new StapleError("validation", `${flag} takes a number of seconds; got "${raw}".`);
  return value;
}

function duration(raw: string | undefined, flag: string): number | null {
  if (raw === undefined) return null;
  const value = parseRelativeSeconds(raw) ?? (/^\d+$/.test(raw.trim()) ? Number(raw) : null);
  if (value === null || value <= 0) throw new StapleError("validation", `${flag} takes a duration (90s, 30m, 2h); got "${raw}".`);
  return value;
}

/** A workspace at `<dir>/.staple/staple.db` (or the legacy `.tasks/`) is worked in `<dir>`. */
function workspaceDirectory(dbFile: string): string {
  const parent = dirname(dbFile);
  return [".staple", ".tasks"].includes(basename(parent)) ? dirname(parent) : process.cwd();
}

export function runDriveCommand(rest: string[]): void {
  const { values } = parseArgs({
    args: rest,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      actor: { type: "string" },
      run: { type: "string" },
      scope: { type: "string" },
      milestone: { type: "string" },
      "started-by": { type: "string" },
      "max-tickets": { type: "string" },
      until: { type: "string" },
      ceiling: { type: "string" },
      "ceiling-account": { type: "string" },
      "gate-owner": { type: "string" },
      "goal-cap": { type: "string" },
      followups: { type: "string" },
      "followup-cap": { type: "string" },
      agent: { type: "string" },
      command: { type: "string" },
      model: { type: "string" },
      "full-access": { type: "boolean" },
      finish: { type: "string" },
      "ticket-timeout": { type: "string" },
      "retry-after": { type: "string" },
      poll: { type: "string" },
      instructions: { type: "string" },
      cwd: { type: "string" },
      "worker-cwd": { type: "string", multiple: true },
      "dry-run": { type: "boolean" },
      "forget-stale-session": { type: "boolean" },
    },
  });
  if (values.help === true) return console.log(DRIVE_HELP);
  const json = values.json === true;

  if (values.agent === undefined) throw new StapleError("validation", `run drive needs --agent: ${[...Object.keys(DRIVE_PROVIDERS), "custom"].join(", ")}.`);
  const finish = (values.finish ?? "in_review") as DriveFinish;
  if (finish !== "in_review" && finish !== "done") throw new StapleError("validation", `--finish is in_review or done; got "${values.finish}".`);
  if (values.scope !== undefined && values.milestone !== undefined) {
    throw new StapleError("validation", "Give --scope or --milestone, not both.");
  }
  const scopeArg = values.scope ?? values.milestone;
  if (values.run !== undefined && scopeArg !== undefined) throw new StapleError("validation", "Give --run <id> to drive a run, or --scope/--milestone to start one, not both.");
  const startOptions = ["max-tickets", "until", "ceiling", "ceiling-account", "gate-owner", "goal-cap", "started-by", "followups", "followup-cap"] as const;
  if (scopeArg === undefined && startOptions.some((flag) => values[flag] !== undefined)) {
    throw new StapleError("validation", "--max-tickets, --until, --ceiling, --gate-owner, --goal-cap, --started-by, --followups and --followup-cap start a run; they need --scope or --milestone.");
  }
  const timeout = duration(values["ticket-timeout"], "--ticket-timeout");
  const retryAfter = seconds(values["retry-after"], "--retry-after");
  // Zero would ask again in a tight loop, starving everything else the process does.
  if (retryAfter !== null && retryAfter <= 0) throw new StapleError("validation", `--retry-after takes a number of seconds above 0; got "${values["retry-after"]}".`);
  const poll = seconds(values.poll, "--poll") ?? 5;
  if (poll <= 0) throw new StapleError("validation", `--poll takes a number of seconds above 0; got "${values.poll}".`);
  const instructionFile = values.instructions === undefined ? null : readInputFile(values.instructions, "--instructions", "utf8");
  // A run this drive starts keeps the file as its own instructions; an attached drive only briefs with it.
  const runInstructions = scopeArg !== undefined && instructionFile !== null ? [{ key: runInstructionKey(values.instructions!), body: instructionFile }] : [];
  const instructions = scopeArg !== undefined ? null : instructionFile;
  const command = values.command ?? null;
  // Refuse a bad provider or template before a run is started or a ticket claimed.
  const probe = Object.fromEntries(PLACEHOLDERS.map((name) => [name, `{${name}}`])) as Parameters<typeof sessionCommand>[2];
  const fullAccess = values["full-access"] === true;
  sessionCommand(values.agent, command, probe, { fullAccess });

  const actor = values.actor ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
  const opened = resolveWorkspace({ db: values.db, ws: values.ws });
  const dbFile = resolve(opened.dbPath);
  const { store } = opened;
  const runs = store.runs();
  const cwd = resolve(values.cwd ?? workspaceDirectory(dbFile));

  const workers = [cwd, ...(values["worker-cwd"] ?? [])].map((dir, index) => ({
    actor: index === 0 ? actor : `${actor.trim()}-${index + 1}`,
    cwd: dir,
  }));
  const parallel = workers.length > 1;

  // What --scope/--milestone starts, read once: the dry run previews exactly this and refuses what start refuses.
  const startInput =
    scopeArg === undefined
      ? null
      : {
          actor,
          scope: scopeArg,
          ...(values["started-by"] !== undefined ? { startedBy: values["started-by"] } : {}),
          parallel,
          maxTickets: positiveInteger(values["max-tickets"], "--max-tickets"),
          until: values.until,
          ceilingPercent: percentOption(values.ceiling, "--ceiling"),
          ceilingAccount: values["ceiling-account"],
          gateOwner: values["gate-owner"],
          followUps: values.followups as FollowUpRunPolicy | undefined,
          followUpCap: positiveInteger(values["followup-cap"], "--followup-cap"),
          goalChildCap: positiveInteger(values["goal-cap"], "--goal-cap"),
          instructions: runInstructions,
        };

  if (parallel) {
    if (!startInput || startInput.maxTickets != null) {
      throw new StapleError("validation", "--worker-cwd needs a new epic scope without --max-tickets. Queue and milestone goal runs use one driver.");
    }
    if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE || process.env.GIT_COMMON_DIR) {
      throw new StapleError("validation", "Unset Git directory and index overrides before starting parallel workers.");
    }
    const paths: string[] = [];
    const checkouts = new Set<string>();
    for (const worker of workers) {
      runs.previewStart({ ...startInput, actor: worker.actor });
      if (!worker.cwd.trim() || !statSync(worker.cwd, { throwIfNoEntry: false })?.isDirectory()) {
        throw new StapleError("validation", `Worker directory does not exist: ${worker.cwd}`);
      }
      worker.cwd = realpathSync(worker.cwd);
      const path = worker.cwd.endsWith(sep) ? worker.cwd : worker.cwd + sep;
      if (paths.some((other) => path.startsWith(other) || other.startsWith(path))) {
        throw new StapleError("validation", "Each worker needs a separate checkout. Worker directories cannot overlap.");
      }
      const metadata = worktreeDirectory(worker.cwd);
      if (!metadata || !statSync(metadata, { throwIfNoEntry: false })?.isDirectory()) {
        throw new StapleError("validation", `Worker directory needs a Git checkout: ${worker.cwd}`);
      }
      const checkout = realpathSync(metadata);
      if (checkouts.has(checkout)) throw new StapleError("validation", "Each worker needs its own Git checkout or linked worktree.");
      checkouts.add(checkout);
      paths.push(path);
    }
  }

  if (values["dry-run"] === true) return dryRun();

  let team: Run[];
  if (startInput !== null) {
    team = store.journaled(() => workers.map((worker) => runs.start({ ...startInput, actor: worker.actor })));
  } else {
    const run = values.run !== undefined ? runs.get(values.run) : runs.liveRunOf(actor);
    if (values.actor !== undefined && values.actor !== run.actor) {
      throw new StapleError("validation", `Run ${run.id} is ${run.actor}'s, not ${values.actor}'s; only its actor drives it.`, { runId: run.id, actor: run.actor });
    }
    team = [run];
  }
  for (const run of team) assertNoLiveDriver(dbFile, run.id);

  /**
   * The handler stays installed for the driver's whole life: the first SIGINT or SIGTERM
   * ends the session (TERM, then KILL after the grace) and the driver; a second one KILLs
   * the session at once. Were it removed after the first, the second would take Node's
   * default action and kill the driver mid-grace, leaving the session running.
   */
  const controller = new AbortController();
  const force = new AbortController();
  const interrupt = (): void => (controller.signal.aborted ? force.abort() : controller.abort());
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  settle(
    (async () => {
      try {
        // Each slot asks the tracker atomically. A waiting slot holds no provider process.
        const results = await Promise.allSettled(team.map(async (run, index) => {
          try {
            const result = await drive({
              store,
              runs,
              dbFile,
              runId: run.id,
              agent: values.agent!,
              command,
              model: values.model ?? null,
              fullAccess,
              finish,
              cwd: workers[index]!.cwd,
              instructions,
              ticketTimeoutMs: timeout === null ? null : timeout * 1000,
              retryAfterSeconds: retryAfter ?? (parallel ? poll : null),
              pollMs: poll * 1000,
              killGraceMs: 5000,
              env: process.env,
              signal: controller.signal,
              force: force.signal,
              forgetStaleSession: values["forget-stale-session"] === true,
              report: (event) => {
                if (json) console.log(JSON.stringify(parallel ? { ...event, worker: run.actor, runId: run.id } : event));
                else {
                  if (parallel) process.stdout.write(`[${run.actor}] `);
                  printEvent(event);
                }
              },
            });
            if (parallel && result.answer.action === "stop" &&
                (result.answer.reason === "touched_main_line" || result.answer.reason === "failure_streak")) {
              stopPeers(run, result.answer.reason);
            }
            return result;
          } catch (error) {
            if (parallel) stopPeers(run, "driver error", true);
            throw error;
          }
        }));
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
        }
        if (results.some((result) => result.status === "fulfilled" && result.value.interrupted)) {
          const run = team[0]!;
          if (!json && parallel) {
            console.log(`Interrupted. Check each worker before resuming it: ${team.map((worker) => worker.id).join(", ")}`);
          } else if (!json) {
            console.log(
              `interrupted: the session was ended and its ticket left held; run ${run.id} is still ${runs.get(run.id).state}. ` +
                `staple run drive --run ${run.id} resumes it, staple run stop ${run.id} ends it`,
            );
          }
          process.exitCode = 130;
        }
      } finally {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", interrupt);
      }
    })(),
    json,
  );

  function stopPeers(source: Run, reason: string, includeSource = false) {
    store.journaled(() => {
      for (const worker of team) {
        if (worker.id !== source.id || includeSource) runs.stop(worker.id, "staple run drive", `${source.actor}: ${reason}`);
      }
    });
  }

  function dryRun(): void {
    // First, as start would: a bad option, or a live run of the actor's over the scope, is refused.
    const preview = startInput === null ? null : runs.previewStart(startInput);
    const existing = scopeArg === undefined ? (values.run !== undefined ? runs.get(values.run) : runs.liveRunOf(actor)) : null;
    const { pick, drain, decision } = runs.previewAction(existing ?? startInput!);
    const next = pick ? { ref: pick.identifier, title: store.getIssue(pick.issueId).title, issueId: pick.issueId } : null;
    const followUp = drain ?? (pick ? store.queue().effectiveQueue({ scope: "follow-ups" }).rows.find(row => row.issueId === pick.issueId)?.followUp : null);
    const runId = existing?.id ?? "<new run>";
    const logDir = runDirectory(dbFile, runId);
    const ref = next?.ref ?? "<ref>";
    const ticketInstructions =
      next === null
        ? []
        : existing !== null
          ? store.instructions(next.issueId, { runId: existing.id })
          : withRunInstructions(store.instructions(next.issueId), runInstructions, { runId, actor, startedAt: null });
    const brief = buildBrief({ ref, title: next?.title ?? "<title>", workspace: cwd, db: dbFile, runId, actor: existing?.actor ?? actor, finish, instructions, followUp, goal: existing ? runs.goalReport(existing) : (preview?.goal ?? null), ticketInstructions, instructionsFile: `${logDir}/001-${ref}.instructions.json`, onFlow: next && stageBlock(store, next.issueId) });
    const briefFile = `${logDir}/001-${ref}.brief.md`;
    const shown = sessionCommand(values.agent!, command, {
      ref,
      title: next?.title ?? "<title>",
      brief,
      brief_file: briefFile,
      workspace: cwd,
      db: dbFile,
      run: runId,
      actor: existing?.actor ?? actor,
      model: values.model ?? "",
      log_dir: logDir,
    }, { fullAccess });
    const env = { STAPLE_AGENT: existing?.actor ?? actor, STAPLE_DB: dbFile, STAPLE_RUN: runId, STAPLE_RUN_TICKET: ref, STAPLE_RUN_INSTRUCTIONS: `${logDir}/001-${ref}.instructions.json` };
    if (json) {
      console.log(JSON.stringify({ dryRun: true, ...(parallel ? { workers } : {}), run: runId, next, decision, cwd, env, unsetEnv: shown.unsetEnv, file: shown.file, args: shown.args, command: shown.display, briefFile, brief }));
      return;
    }
    console.log(`dry run: nothing started, nothing claimed`);
    console.log(`run      ${runId}${next ? `; next ticket ${next.ref} ${next.title}` : "; no ticket is takeable now"}`);
    console.log(`cwd      ${cwd}`);
    if (parallel) for (const worker of workers) console.log(`worker   ${worker.actor} · ${worker.cwd}`);
    console.log(`env      ${Object.entries(env).map(([key, value]) => `${key}=${value}`).join(" ")}${shown.unsetEnv.length ? ` (unset ${shown.unsetEnv.join(" ")})` : ""}`);
    console.log(`command  ${shown.display}`);
    console.log(`brief    ${briefFile}\n\n${brief}`);
  }
}

function printEvent(event: DriveEvent): void {
  switch (event.event) {
    case "attached":
      return console.log(`driving run ${event.runId} with ${event.agent} (pid ${event.pid} on ${event.host})\nlogs     ${event.logDir}`);
    case "stale_session_forgotten":
      return console.log(`going on past process group ${event.pid}, left by a dead driver (pid ${event.driverPid})${event.ticket ? ` on ${event.ticket}` : ""}: not ended (--forget-stale-session)`);
    case "main_line_unguarded":
      return console.error(`warning  the main line is not guarded: ${event.reason}`);
    case "main_line_moved":
      if (event.byFlow) return console.log(`landed   ${event.ref}'s session moved the main line (${event.moves.join(", ")}), as its flow has it`);
      return console.log(`STOPPING ${event.ref}'s session moved the main line (${event.moves.join(", ")}): recorded failed, run stopped for a person to look`);
    case "take":
      if (event.recorded) console.log(`recorded ${event.recorded.ref} ${event.recorded.outcome}${event.recorded.reason ? `: ${event.recorded.reason}` : ""}`);
      return console.log(`take     ${event.ref} ${event.title}${event.resumed ? " (resumed)" : ""}`);
    case "session_started":
      return console.log(`session  pid ${event.pid}: ${event.command.length > 160 ? `${event.command.slice(0, 157)}...` : event.command}\n         stdout ${event.stdout}\n         stderr ${event.stderr}`);
    case "attempt_heartbeat_failed":
      return console.error(`warning  ${event.ref}: the attempt heartbeat failed, the session goes on: ${event.message}`);
    case "overlap_warning":
      return console.error(`warning  ${event.ref}: overlaps ${event.overlaps.map((o) => `${o.otherRef} (${o.files.join(", ")})`).join("; ")}`);
    case "release_requested":
      return console.error(`warning  ${event.ref}: ${event.message}`);
    case "session_ended": {
      const how = event.ended === "exited" ? `exited ${event.exitCode ?? event.signal}` : event.ended;
      return console.log(`ended    ${event.ref} ${how} after ${event.seconds}s${event.outcome ? ` -> ${event.outcome}: ${event.reason}` : event.nextSession ? ` -> a fresh session takes it on at ${event.nextSession}` : " -> the tracker reads the outcome"}`);
    }
    case "wait":
      if (event.recorded) console.log(`recorded ${event.recorded.ref} ${event.recorded.outcome}${event.recorded.reason ? `: ${event.recorded.reason}` : ""}`);
      return console.log(`wait     ${event.reason}: ${event.message} (again in ${event.retryAfterSeconds}s)`);
    case "stop":
      if (event.recorded) console.log(`recorded ${event.recorded.ref} ${event.recorded.outcome}${event.recorded.reason ? `: ${event.recorded.reason}` : ""}`);
      return console.log(`stop     ${event.reason}: ${event.message}`);
  }
}
