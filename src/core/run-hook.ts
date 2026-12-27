/**
 * Interactive adapters for autopilot runs (design/runs.md, "Interactive sessions: stop
 * hooks"): a session a person is already in keeps working a run's tickets because its
 * agent CLI asks `staple run hook <provider>` whenever the agent is about to end its turn.
 *
 * The hook is a thin translation of {@link RunStore.continue}: the tracker decides, the
 * provider's hook contract only carries the answer. Everything here is provider-neutral;
 * each provider's stdin payload and stdout contract live in `run-hook-providers.ts`.
 *
 * ## Binding: which session drives which run
 *
 * A hook fires for EVERY session of the CLI it is installed in, so it acts only for a
 * session that was explicitly bound to a run (`staple run hook bind`, which reads the
 * session id the CLI exports to its tool shells). The binding is a small file in the staple
 * home, `run-sessions/<provider>@<sessionRef>.json`, naming the run and its workspace
 * database: the session may `cd` into a worktree the workspace cannot be found from.
 * A CLI that exports no session id to its shells gets a pending binding instead,
 * claimed by its next stop in the same directory ({@link claimPending}). One run, one
 * session: a second binding is refused. An unbound session is never touched. So is a
 * session `run drive` started (it sets `STAPLE_RUN_TICKET`), and a run a live driver
 * is attached to: two adapters must never work one run.
 *
 * ## The decision, in order
 *
 *   1. The run's current ticket is still held by its actor in an active status: block,
 *      telling the agent to finish it (or state the failure). Nothing is recorded.
 *   2. It was handed on without a `review: ...` comment since it was taken: block, asking
 *      for the review. The rule `run drive` enforces (no_review), reached the interactive
 *      way: a person's session is asked to do it rather than failed for skipping it.
 *   3. It was handed on without a complete worklog from this tenure: block, asking for
 *      Done, Next, and Files touched. The same loop limits and human stop still apply.
 *      On a flow, 2 and 3 are not asked: its gates were, as its outcome was recorded
 *      (`flow-guard.ts`), and 1 names the outcomes there are to record. One handed on by a
 *      status past its flow is held as `past_flow`.
 *   4. Otherwise `continue` answers: `take` blocks with the next ticket (already claimed);
 *      `wait` lets the session stop with a message (a wait can last hours, and holding a
 *      session in a loop burns its turn budget for nothing); `stop` lets it stop, prints the
 *      reason, and removes the binding.
 *
 * ## Never trap the person
 *
 * Every provider has a loop signal (Claude Code's `stop_hook_active`: this stop follows a
 * continuation a stop hook caused). While it is set, the same reminder (the same kind on the
 * same ticket) is given at most {@link DEFAULT_MAX_REPEATS} times in a row, and at most
 * {@link DEFAULT_MAX_BLOCKS} continuations are asked for in a row; past either the session
 * is let go with a message, and the run stays as it is. A fresh prompt from the person
 * resets both. `staple run stop` (or the UI's Stop) ends the run, and the next hook lets the
 * session stop. Any error inside the hook lets the session stop too: the adapter maps every
 * failure to "allow", never to its provider's blocking exit code.
 */
import { describeSource, summarizeInstructionChanges } from "./instructions.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import { stapleHome } from "../config/home.js";
import { writeFileAtomic } from "../config/atomic.js";
import { reviewedSince } from "./flow-evidence.js";
import { mergeRule, resumedAt } from "./run-brief.js";
import { flowSettles } from "./flow-guard.js";
import { blockText, nextSessionStage, stageBlock, stageOf, type Merging } from "./flow-stage-block.js";
import { databaseFile, readDriver } from "./run-attachment.js";
import type { ContinueAnswer, Run, RunStore } from "./run-store.js";
import { shellQuote } from "./run-driver.js";
import { HOOK_PROVIDERS } from "./run-hook-providers.js";
import { sessionStamp } from "./session-identity.js";
import { sessionRefOf } from "./telemetry/formats.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, nowIso } from "./types.js";
import { checkpointedSince, worklogReminder } from "./run-worklog.js";

/** The same reminder, in a row, before the session is let go. */
export const DEFAULT_MAX_REPEATS = 2;
/** Continuations asked for in a row (one prompt from the person) before the session is let go. */
export const DEFAULT_MAX_BLOCKS = 20;

/** The caller supplies the session id. Only its harness-scoped reference goes to disk. */
export interface SessionBinding {
  provider: string;
  session: string;
  runId: string;
  /** The workspace database the run lives in. */
  db: string;
  actor: string;
  boundAt: string;
  /** The loop guard's memory: the reminders given since the person last prompted. */
  streak: HookStreak;
}

export type StoredBinding = Omit<SessionBinding, "session"> & { sessionRef: string };

export interface HookStreak {
  /** What the last block was about: `<why>:<ref>`; null when the last answer was not a block. */
  key: string | null;
  /** How many times in a row that same block was given. */
  repeats: number;
  /** How many blocks in a row, whatever they were about. */
  blocks: number;
}

const FRESH_STREAK: HookStreak = { key: null, repeats: 0, blocks: 0 };

/** Why the hook let the session stop. */
export type HookAllowWhy =
  | "unbound"
  | "driven_session"
  | "subagent"
  | "driver_attached"
  | "run_gone"
  | "waiting"
  | "stopped"
  | "next_session"
  | "repeat_guard"
  | "block_guard"
  | "error";

/** Why the hook kept the session going. */
export type HookBlockWhy = "unfinished" | "past_flow" | "no_review" | "no_worklog" | "take";

/**
 * What a stop hook answers, provider-neutral. `message` on an allow is for the person
 * (shown by the provider where it can); `reason` on a block is for the agent.
 */
export type HookVerdict =
  | { action: "allow"; why: HookAllowWhy; message: string | null }
  | { action: "block"; why: HookBlockWhy; ref: string; reason: string };

/** What a provider's payload says, reduced to what the decision reads. */
export interface StopEvent {
  /** The provider's session id; null when the payload carries none. */
  session: string | null;
  /** The session's working directory (its project root), where the payload says; claims a pending binding. */
  cwd: string | null;
  /** This stop follows a continuation a stop hook caused (the provider's loop signal). */
  continuing: boolean;
  /** The event fired inside a sub-agent, not the session the person is in. */
  subagent: boolean;
}

export interface HookLimits {
  maxRepeats: number;
  maxBlocks: number;
}

// ---------------------------------------------------------------- bindings

export function sessionsDirectory(): string {
  return join(stapleHome(), "run-sessions");
}

function bindingRef(provider: string, session: string): string {
  return sessionRefOf(HOOK_PROVIDERS[provider]?.harness ?? provider, session);
}

/** The @ cannot occur in a legacy sanitized name, even for an id that looks like a hash. */
export function bindingPath(provider: string, session: string): string {
  return join(sessionsDirectory(), `${safeName(provider)}@${bindingRef(provider, session)}.json`);
}

type BindingFile = StoredBinding | SessionBinding | PendingBinding;

function readBindingFile(path: string): BindingFile | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as BindingFile;
    if (typeof value?.provider !== "string" || typeof value.runId !== "string") return null;
    if ("sessionRef" in value && typeof value.sessionRef === "string") return value;
    if ("session" in value && typeof value.session === "string") return value;
    return "cwd" in value && typeof value.cwd === "string" && typeof value.expiresAt === "string" ? value : null;
  } catch {
    return null;
  }
}

function matchesSession(value: BindingFile, provider: string, session: string): value is StoredBinding {
  return value.provider === provider && "sessionRef" in value && value.sessionRef === bindingRef(provider, session);
}

/** Different ids can have the same old filename. Check the contents even for cleanup. */
function legacyBinding(provider: string, session: string) {
  const path = join(sessionsDirectory(), `${safeName(provider)}-${safeName(session)}.json`);
  const value = readBindingFile(path);
  return value?.provider === provider && "session" in value && value.session === session ? { path, value } : null;
}

function removeLegacyBinding(provider: string, session: string): boolean {
  const legacy = legacyBinding(provider, session);
  if (!legacy) return false;
  rmSync(legacy.path, { force: true });
  return true;
}

/** Project only shared fields so the on-disk and in-memory identities stay separate. */
function bindingFields({ provider, runId, db, actor, boundAt, streak }: SessionBinding | StoredBinding) {
  return { provider, runId, db, actor, boundAt, streak: streak ?? { ...FRESH_STREAK } };
}

export function readBinding(provider: string, session: string): SessionBinding | null {
  const current = readBindingFile(bindingPath(provider, session));
  if (current && !matchesSession(current, provider, session)) return null;
  const binding = current ?? legacyBinding(provider, session)?.value;
  return binding ? { ...bindingFields(binding), session } : null;
}

function storedBinding(binding: SessionBinding | StoredBinding): StoredBinding {
  const sessionRef = "sessionRef" in binding ? binding.sessionRef : bindingRef(binding.provider, binding.session);
  return { ...bindingFields(binding), sessionRef };
}

function writeBinding(binding: SessionBinding): void {
  const { provider, session } = binding;
  writeFileAtomic(bindingPath(provider, session), `${JSON.stringify(storedBinding(binding), null, 2)}\n`);
  // Migrate only after the atomic replacement succeeds.
  removeLegacyBinding(provider, session);
}

interface RunBindingFile {
  path: string;
  value: BindingFile;
  legacyPath?: string;
}

function bindingFiles(): RunBindingFile[] {
  const dir = sessionsDirectory();
  if (!existsSync(dir)) return [];
  const files = new Map<string, RunBindingFile>();
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    const value = readBindingFile(path);
    if (value) files.set(path, { path, value });
  }
  // A rebind can be interrupted after the rename. As in readBinding, the new
  // file owns the session even if the legacy copy still names a different run.
  for (const [path, { value }] of files) {
    if (!("session" in value) || "sessionRef" in value || typeof value.session !== "string") continue;
    const { provider, session } = value;
    const current = files.get(bindingPath(provider, session));
    if (!current || !matchesSession(current.value, provider, session)) continue;
    current.legacyPath = path;
    files.delete(path);
  }
  return [...files.values()];
}

/** The sessions bound to `runId`, any provider. */
export function sessionsOfRun(runId: string): StoredBinding[] {
  const sessions: StoredBinding[] = [];
  for (const { value } of bindingFiles()) {
    if (value.runId !== runId || "expiresAt" in value) continue;
    sessions.push(storedBinding(value));
  }
  return sessions;
}

function otherSession(runId: string, provider: string, session?: string): StoredBinding | undefined {
  const ref = session === undefined ? undefined : bindingRef(provider, session);
  return sessionsOfRun(runId).find((binding) => binding.provider !== provider || binding.sessionRef !== ref);
}

/** The unexpired pending bindings for `runId`. */
function pendingOfRun(runId: string, now = new Date()): PendingBinding[] {
  return bindingFiles()
    .map((file) => file.value)
    .filter((value): value is PendingBinding => value.runId === runId && "expiresAt" in value && Date.parse(value.expiresAt) > now.getTime());
}

/**
 * One run, one session: refused (`conflict`) when another session is bound to the run, or a
 * pending binding made elsewhere waits for one. `except` is the binding being replaced.
 */
function assertRunFree(run: Run, except: { provider: string; session?: string; pendingFile?: string }): void {
  const other = otherSession(run.id, except.provider, except.session);
  const pending = pendingOfRun(run.id).find((binding) => pendingPath(binding.provider, binding.cwd) !== except.pendingFile);
  if (other === undefined && pending === undefined) return;
  const holder = other !== undefined ? `${other.provider} session ${other.sessionRef}` : `a pending ${pending!.provider} binding in ${pending!.cwd}`;
  throw new StapleError("conflict", `Run ${run.id} is already bound to ${holder}; one run is worked by one session. To move it, first: staple run hook unbind --run ${run.id}`, {
    runId: run.id,
    boundTo: other !== undefined ? { provider: other.provider, sessionRef: other.sessionRef } : { provider: pending!.provider, cwd: pending!.cwd },
  });
}

/** Remove every binding of `runId`, pending ones included; how many there were. */
export function unbindRun(runId: string): number {
  let removed = 0;
  for (const file of bindingFiles()) {
    if (file.value.runId !== runId) continue;
    // Remove any shadowed copy first so it cannot become active again.
    if (file.legacyPath) rmSync(file.legacyPath, { force: true });
    rmSync(file.path, { force: true });
    removed += 1;
  }
  return removed;
}

/** True when a binding was there to remove. */
export function unbindPending(provider: string, cwd: string): boolean {
  const path = pendingPath(provider, physical(cwd));
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

/** True when a binding was there to remove. */
export function unbindSession(provider: string, session: string): boolean {
  const removedLegacy = removeLegacyBinding(provider, session);
  const path = bindingPath(provider, session);
  if (!existsSync(path)) return removedLegacy;
  rmSync(path, { force: true });
  return true;
}

/** The workspace database of a run that may be bound: live, and not being driven. */
function bindableDb(store: WorkspaceStore, run: Run): string {
  if (run.state !== "active" && run.state !== "paused") {
    throw new StapleError("conflict", `Run ${run.id} has ended (${run.stop?.reason ?? run.state}); only a live run can be bound.`, { runId: run.id, state: run.state });
  }
  const dbFile = databaseFile(store.db);
  if (dbFile === null) throw new StapleError("validation", "An in-memory workspace cannot be bound to a session.");
  const driver = readDriver(dbFile, run.id);
  if (driver !== null && driver.alive !== false) {
    throw new StapleError("conflict", `Run ${run.id} is being driven by staple run drive (pid ${driver.pid} on ${driver.host}); a session cannot work it too.`, {
      runId: run.id,
      driver: { pid: driver.pid, host: driver.host },
    });
  }
  return dbFile;
}

/**
 * Bind a provider's session to a live run: from now on that session's stop hook works the
 * run. Refused for an ended run and for a run a live `run drive` is attached to (the driver
 * owns its tickets). Rebinding a session to another run replaces its binding.
 */
export function bindSession(input: { store: WorkspaceStore; run: Run; provider: string; session: string }): SessionBinding {
  const db = bindableDb(input.store, input.run);
  const session = input.session.trim();
  if (session === "") throw new StapleError("validation", "The session id is empty.");
  assertRunFree(input.run, { provider: input.provider, session });
  mkdirSync(sessionsDirectory(), { recursive: true });
  const binding: SessionBinding = { provider: input.provider, session, runId: input.run.id, db, actor: input.run.actor, boundAt: nowIso(), streak: { ...FRESH_STREAK } };
  writeBinding(binding);
  return binding;
}

// ---------------------------------------------------------------- pending bindings

/** How long a pending binding waits for its session's first stop. */
export const PENDING_BINDING_TTL_SECONDS = 600;

/**
 * A binding waiting for its session. Most CLIs document no variable that tells a shell
 * command its session id, so `bind` without one records the directory it ran in, and the
 * first stop hook of that provider whose session works in that directory (or below it)
 * claims it: the agent that ran `bind` ends its turn next, so that stop is almost always
 * its own. `--session <id>` binds exactly, and is the way to be sure.
 */
export interface PendingBinding {
  provider: string;
  cwd: string;
  runId: string;
  db: string;
  actor: string;
  boundAt: string;
  expiresAt: string;
}

function physical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_");
}

function pendingPath(provider: string, cwd: string): string {
  return join(sessionsDirectory(), `${safeName(provider)}-pending-${createHash("sha256").update(cwd).digest("hex").slice(0, 16)}.json`);
}

export function bindPending(input: { store: WorkspaceStore; run: Run; provider: string; cwd: string; now?: Date }): PendingBinding & { file: string } {
  const db = bindableDb(input.store, input.run);
  const now = input.now ?? new Date();
  const cwd = physical(input.cwd);
  assertRunFree(input.run, { provider: input.provider, pendingFile: pendingPath(input.provider, cwd) });
  const pending: PendingBinding = {
    provider: input.provider,
    cwd,
    runId: input.run.id,
    db,
    actor: input.run.actor,
    boundAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PENDING_BINDING_TTL_SECONDS * 1000).toISOString(),
  };
  mkdirSync(sessionsDirectory(), { recursive: true });
  const file = pendingPath(input.provider, cwd);
  writeFileAtomic(file, `${JSON.stringify(pending, null, 2)}\n`);
  return { ...pending, file };
}

/**
 * Turn a pending binding made in `cwd`, or in a directory above it, into this session's
 * binding: the session works where `bind` ran or below it, never above it. A run another
 * session is already bound to is not claimed. The claim is a rename, so of two sessions stopping at once exactly
 * one gets it. An expired pending binding is removed, never claimed.
 */
export function claimPending(provider: string, session: string, cwd: string, now = new Date()): SessionBinding | null {
  const dir = sessionsDirectory();
  if (!existsSync(dir)) return null;
  const root = physical(cwd);
  const prefix = `${safeName(provider)}-pending-`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const path = join(dir, name);
    const pending = readBindingFile(path);
    if (pending?.provider !== provider || !("expiresAt" in pending)) continue;
    if (Date.parse(pending.expiresAt) <= now.getTime()) {
      rmSync(path, { force: true });
      continue;
    }
    // The session works where bind ran, or below it; never above it (a session in $HOME is
    // not the one that ran bind in a project).
    if (root !== pending.cwd && !root.startsWith(pending.cwd.endsWith(sep) ? pending.cwd : `${pending.cwd}${sep}`)) continue;
    // A run another session already works is not claimed by a second one.
    if (otherSession(pending.runId, provider, session)) continue;
    const claimed = `${path}.claimed-${process.pid}`;
    try {
      renameSync(path, claimed);
    } catch {
      continue; // another session claimed it first
    }
    rmSync(claimed, { force: true });
    const binding: SessionBinding = { provider, session, runId: pending.runId, db: pending.db, actor: pending.actor, boundAt: nowIso(), streak: { ...FRESH_STREAK } };
    writeBinding(binding);
    return binding;
  }
  return null;
}

// ---------------------------------------------------------------- the decision

/**
 * The provider-neutral stop decision for one hook call. Reads the binding, opens nothing
 * itself (the caller opens `binding.db`), and writes the streak back or removes the
 * binding as the verdict requires.
 */
export function decideStop(input: {
  event: StopEvent;
  binding: SessionBinding;
  store: WorkspaceStore;
  runs: RunStore;
  limits: HookLimits;
}): HookVerdict {
  const { event, binding, store, runs, limits } = input;
  const streak: HookStreak = event.continuing ? { ...binding.streak } : { ...FRESH_STREAK };
  const allow = (why: HookAllowWhy, message: string | null, unbind = false): HookVerdict => {
    if (unbind) unbindSession(binding.provider, binding.session);
    else writeBinding({ ...binding, streak: { ...FRESH_STREAK } });
    return { action: "allow", why, message };
  };
  /** Past `--max-blocks` continuations in a row, whatever they were for, the session may stop. */
  const blockLimitReached = (): HookVerdict | null =>
    event.continuing && streak.blocks >= limits.maxBlocks
      ? allow(
          "block_guard",
          `staple autopilot: letting the session stop after ${limits.maxBlocks} continuations in a row. Run ${short(binding.runId)} is still live; prompt the agent to carry on, or end it: staple run stop ${short(binding.runId)}.`,
        )
      : null;
  /** A block, unless the loop guards say enough: the same one too often, or too many of any kind. */
  const block = (why: HookBlockWhy, ref: string, reason: string): HookVerdict => {
    const limited = blockLimitReached();
    if (limited !== null) return limited;
    const key = `${why}:${ref}`;
    const repeats = event.continuing && streak.key === key ? streak.repeats + 1 : 1;
    if (why !== "take" && repeats > limits.maxRepeats) {
      return allow(
        "repeat_guard",
        `staple autopilot: letting the session stop after ${limits.maxRepeats} reminders in a row about ${ref} (${why}). Run ${short(binding.runId)} is still live. Prompt the agent to carry on, or end the run: staple run stop ${short(binding.runId)}.`,
      );
    }
    writeBinding({ ...binding, streak: { key, repeats, blocks: streak.blocks + 1 } });
    return { action: "block", why, ref, reason };
  };

  let run: Run;
  try {
    run = runs.get(binding.runId);
  } catch {
    return allow("run_gone", `staple autopilot: run ${short(binding.runId)} is not in ${binding.db} any more; this session is no longer bound to it.`, true);
  }
  const live = run.state === "active" || run.state === "paused";
  if (live) {
    const driver = readDriver(binding.db, run.id);
    if (driver !== null && driver.alive !== false) return { action: "allow", why: "driver_attached", message: null };
  }

  const current = live ? run.tickets.find((ticket) => ticket.outcome === null) : undefined;
  if (current !== undefined) {
    const issue = currentIssue(store, current.issueId);
    if (issue !== null) {
      const ref = issue.identifier;
      const as = actorPrefix(run.actor, binding.db);
      const flow = flowSettles(store, issue.id, run.actor, current.takenAt);
      if (issue.checkoutAgent === run.actor && store.isActiveStatus(issue.status)) {
        // Taken there by this session, which was bound when it was. A session bound since is the one to do it.
        const next = flow && nextSessionStage(store, issue.id, binding.boundAt > current.takenAt ? binding.boundAt : current.takenAt);
        if (next) {
          return allow(
            "next_session",
            `staple autopilot: ${ref} is at ${next} now, and its review has to come from another session than the work. This session is done with it. In a new one: staple run hook bind --run ${short(run.id)}, then work ${ref}, which run ${short(run.id)} still holds. Or let a driver go on: staple run drive --run ${short(run.id)}.`,
            true,
          );
        }
        return block("unfinished", ref, unfinishedReason({ ref, title: issue.title, status: issue.status, run, as, record: flow?.record, merge: flow === null ? "person" : stageBlock(store, issue.id)?.stage.merge ?? "person" }));
      }
      const category = store.categoryOf(issue.status);
      const handedOn = category === "done" || category === "review" || category === "gated";
      if (handedOn && flow?.past) return block("past_flow", ref, `staple autopilot: ${flow.past}. Take it back (${as} staple checkout ${ref}) and record what came of its stage: staple flow show ${ref}. If a person decided it, tell them the run waits on it and end your turn.`);
      // On a flow the gates held it to its review and its worklog, as it was recorded.
      if (flow === null && handedOn && !reviewedSince(store.db, issue.id, current.takenAt)) {
        return block("no_review", ref, noReviewReason({ ref, status: issue.status, as }));
      }
      if (flow === null && handedOn && !checkpointedSince(store, issue.id, current.takenAt)) {
        return block("no_worklog", ref, `staple autopilot: ${ref} needs a current worklog since the run took it. Run every staple command as the run's actor, on its workspace: ${as} staple ...\n${worklogReminder(ref)}`);
      }
    }
  }

  // Read again BEFORE continue (block() reads it too): a take the session will not be given
  // the turn for is never claimed.
  const limited = blockLimitReached();
  if (limited !== null) return limited;

  const answer = runs.continue({ run: run.id, stamp: () => sessionStamp() });
  if (answer.action === "take") {
    return block("take", answer.ref, takeReason({ answer, db: binding.db }));
  }
  if (answer.action === "wait") {
    return allow(
      "waiting",
      `staple autopilot: run ${short(answer.run.id)} waits (${answer.reason}): ${answer.message} Nothing was taken, so the session may stop. Ask again with "staple run continue --run ${short(answer.run.id)}", or end the run with "staple run stop ${short(answer.run.id)}".`,
    );
  }
  const recorded = answer.recorded ? ` Recorded ${answer.recorded.ref} ${answer.recorded.outcome}${answer.recorded.reason ? ` (${answer.recorded.reason})` : ""}.` : "";
  const stop = answer.run?.stop ?? null;
  const who = stop?.by ? ` Stopped by ${stop.by}${stop.note ? `: ${stop.note}` : ""}.` : "";
  return allow("stopped", `staple autopilot: run ${short(answer.run?.id ?? run.id)} ended: ${answer.reason}. ${answer.message}${who}${recorded}`, true);
}

/** Apply every guard that needs no workspace, then {@link decideStop}. What each provider adapter calls. */
export function stopHook(input: {
  provider: string;
  event: StopEvent;
  limits: HookLimits;
  env: NodeJS.ProcessEnv;
  open: (db: string) => { store: WorkspaceStore; runs: RunStore };
}): HookVerdict {
  const { event } = input;
  // A session run drive started works one ticket and exits; the driver asks continue, not it.
  if ((input.env.STAPLE_RUN_TICKET ?? "") !== "") return { action: "allow", why: "driven_session", message: null };
  if (event.subagent) return { action: "allow", why: "subagent", message: null };
  if (event.session === null) return { action: "allow", why: "unbound", message: null };
  const binding = readBinding(input.provider, event.session) ?? (event.cwd === null ? null : claimPending(input.provider, event.session, event.cwd));
  if (binding === null) return { action: "allow", why: "unbound", message: null };
  if (!existsSync(binding.db)) {
    unbindSession(input.provider, event.session);
    return { action: "allow", why: "run_gone", message: `staple autopilot: the workspace ${binding.db} of run ${short(binding.runId)} is gone; this session is no longer bound to it.` };
  }
  const { store, runs } = input.open(binding.db);
  return decideStop({ event, binding, store, runs, limits: input.limits });
}

// ---------------------------------------------------------------- reading the store

function currentIssue(store: WorkspaceStore, issueId: string): ReturnType<WorkspaceStore["getIssue"]> | null {
  try {
    return store.getIssue(issueId);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- what the agent is told

function short(runId: string): string {
  return runId.slice(0, 8);
}

/** The environment every staple command of the session needs, so it acts as the run's actor on the run's workspace. */
function actorPrefix(actor: string, db: string): string {
  return `STAPLE_AGENT=${shellQuote(actor)} STAPLE_DB=${shellQuote(db)}`;
}

function unfinishedReason(input: { ref: string; title: string; status: string; run: Run; as: string; record?: string; merge: Merging }): string {
  const { ref, run, record } = input;
  return `staple autopilot: ${ref} "${input.title}" is still checked out to ${run.actor} and ${input.status}: finish it before you stop. Run every staple command as the run's actor, on its workspace: ${input.as} staple ...
${record === undefined ? `- Finish: run its gates, review the change adversarially and record it (staple comment ${ref} "review: ..."), comment the evidence, then hand it on: staple status ${ref} in_review --json`
    : `- It is on a flow. Do what its stage asks (staple flow show ${ref}, staple flow gates ${ref}), then record what came of it:\n${record}`}
- Cannot finish: comment exactly why, then staple run continue --run ${short(run.id)} --outcome failed --reason "<why>" --json, and do what it answers.
- The person asked you to stop the autopilot: staple run stop ${short(run.id)} -m "<why>" --json
${input.merge === "person" ? "Never merge to master or main." : mergeRule(input.merge)}`;
}

function noReviewReason(input: { ref: string; status: string; as: string }): string {
  const { ref, as } = input;
  return `staple autopilot: ${ref} is ${input.status} but has no review since the run took it. Before the run moves on, review the change as a skeptic whose job is to find where it fails ${ref}'s acceptance criteria: reproduce, do not read (a separate reviewer sub-agent if you can start one). Fix what it finds, then record it: ${as} staple comment ${ref} "review: <findings and what you did about each>". Then end your turn.`;
}

/** The message a `take` blocks with: the ticket, how to work it, and the instructions that bind it. Exported for its test. */
export function takeReason(input: { answer: Extract<ContinueAnswer, { action: "take" }>; db: string }): string {
  const { answer } = input;
  const { ref, run } = answer;
  const as = actorPrefix(run.actor, input.db);
  const goalCheck = run.goal?.children.some((child) => child.identifier === ref && child.purpose === "goal_check") === true;
  const milestone = answer.followUp ? null : answer.goal?.milestone.identifier ?? null;
  const onFlow = stageOf(answer);
  const lines = [
    `staple autopilot: next ticket ${ref} "${answer.title}". It is already checked out to ${run.actor} for you: do not check it out again.`,
    answer.resumed && onFlow ? `Resuming: ${resumedAt(ref, onFlow)}` : answer.resumed ? `Resuming: ${ref} was left unfinished. Read its comments, plan and worklog first and carry on from there; an earlier review does not count.` : answer.why,
    `Run every staple command as the run's actor, on its workspace: ${as} staple ...`,
    worklogReminder(ref),
  ];
  if (answer.resumed && answer.followUp) lines.push(`Follow-up from ${answer.followUp.foundIn} (${answer.followUp.priority}).`);
  if (goalCheck && milestone !== null) {
    lines.push(
      `This is the goal check of milestone ${milestone}: change no code. Judge each criterion that is not met against the evidence, and record each verdict: staple milestone criterion ${milestone} <n> --met --evidence <ticket|ticket:doc|text>, or --unmet --evidence "<what is missing>" --follow-up "<title of the work that meets it>". Review your verdicts adversarially, comment "review: ...", then ${onFlow ? "record what came of its stage" : `close it: staple done ${ref} --json`}.`,
      ...(onFlow ? [`It is on a flow:\n${blockText(onFlow)}`] : []),
    );
  } else if (onFlow) {
    lines.push(
      `It is on a flow, which says what to do and how it goes on:\n${blockText(onFlow)}`,
      `1. Read it: staple show ${ref} --json. Its acceptance criteria are the definition of done, and the stage above is what to do now.`,
      `2. Work on a branch and record it: staple branch ${ref} <name>. Keep a worklog. ${mergeRule(onFlow.stage.merge)}`,
      `3. Record what the gates go by: staple flow evidence, staple flow review and staple flow finding (staple flow --help). staple flow gates ${ref} says what is still missing.`,
      `4. Record what came of the stage with one of its commands above, never with a status. Then read ${ref} again: go on with the stage it is at now, unless that waits on a person or its review has to come from a new session. There, end your turn.`,
    );
  } else {
    lines.push(
      `1. Read it: staple show ${ref} --json. Its acceptance criteria are the definition of done.`,
      `2. Comment a branch pointer, store a plan (staple doc ${ref} plan --put <file>) and keep a worklog. Work on a branch; never merge to master or main, never push to them.`,
      `3. Run the repository's gates and read the counts. Green gates are not evidence on their own.`,
      `4. Review adversarially before you hand it on (a separate reviewer sub-agent if you can), fix what it finds, and record it: staple comment ${ref} "review: ...".`,
      `5. File separate follow-ups with staple new "<title>" --found-in ${ref}. Leave them detached (no --parent, queue add or milestone add). Use high or critical for urgent findings. Add --blocks only for a blocker.`,
      `6. Comment the evidence, then: staple status ${ref} in_review --json.`,
    );
  }
  if (!goalCheck && milestone !== null) {
    lines.push(`This run's goal is milestone ${milestone}: when your work is evidence that one of its criteria is met, mark it (staple milestone criterion ${milestone} <n> --met --evidence ${ref}). Mark only what your work shows.`);
  }
  const effective = answer.instructions.filter((entry) => entry.effective);
  if (effective.length > 0) {
    /**
     * Named, not pasted: a hook's reason is one message in the transcript, and the documents
     * can be long. The session reads them in full with the command, which also adds the
     * run's own instructions.
     */
    lines.push(
      `Instructions bind this ticket: ${effective.map((entry) => `${entry.key} (${describeSource(entry.source)})`).join(", ")}. Read them before you start and follow them while you work: ${as} staple instructions ${ref} --run ${run.id}`,
    );
  }
  if (answer.instructionsChanged.length > 0) {
    lines.push(`Changed since the last ticket: ${summarizeInstructionChanges(answer.instructionsChanged, ref)}.`);
    if (effective.length === 0) lines.push("No instructions currently apply to this ticket.");
  }
  lines.push(
    `If you cannot finish, comment why, then staple run continue --run ${short(run.id)} --outcome failed --reason "<why>" --json and do what it answers.`,
    `When it is handed on, end your turn: this hook asks the tracker for the next ticket. The person can end the run at any time with staple run stop ${short(run.id)}.`,
  );
  return lines.join("\n");
}
