/**
 * What a session's Stop says about the tickets it works.
 *
 * Every assist Stop is recorded, and connects the session to the open attempts that already
 * name it (`session-identity.ts` hashes the same id at checkout), in any workspace on this
 * machine. A connection is attribution only: it never answers a Stop.
 *
 * `run hook pair` is the manual override: it names one exact worker attempt for a session
 * that was not identified at checkout, and authorizes reminders there when asked. A callback
 * can read that attempt, never select a new one or call run continue. `unpair` ends the
 * override and its reminders, and leaves the connections its Stops made.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { installation, installationId, installedMode, type HookMode } from "./hook-installation.js";
import { databaseFile } from "./run-attachment.js";
import type { HookLimits, HookVerdict, StopEvent } from "./run-hook.js";
import { HOOK_INSTALL_SCOPES, HOOK_PROVIDERS, providerByHarness, type HookProvider } from "./run-hook-providers.js";
import { openSqlite } from "./sqlite.js";
import { WorkspaceStore } from "./store.js";
import { openWorkersOfSession } from "./telemetry/attempt-link.js";
import { attemptUsage } from "./telemetry/attempt-usage.js";
import { latestSessionOf } from "./telemetry/attempt-records.js";
import { acquireLockFile } from "./telemetry/collection/codex-collect.js";
import { observedBinding } from "./telemetry/attempts.js";
import { sessionRefOf } from "./telemetry/formats.js";
import { StapleError } from "./types.js";
import { holderWorklog } from "./worklog-standing.js";

const FRESH = 15 * 60_000;
const LIFETIME = 24 * 60 * 60_000;
/** A connected session's next Stop can be a weekend away: long enough that the ticket does not read as never connected. */
const CONNECTED = 30 * LIFETIME;
const pairing = z.object({
  db: z.string(),
  issueId: z.string(),
  actor: z.string(),
  attemptId: z.string(),
  runId: z.string().nullable(),
  expires: z.number(),
  reminders: z.boolean(),
  repeats: z.number(),
});
const observation = z.object({
  provider: z.string(),
  installation: installationId,
  model: z.string().optional(),
  binding: z.string().nullable().optional(),
  ref: z.string().regex(/^[a-f0-9]{16}$/),
  seen: z.number(),
  /** The open attempts that named this session at its last Stop. */
  attempts: z.array(z.string()).default([]),
  pair: pairing.nullable(),
});
type Observation = z.infer<typeof observation>;
const file = (home = stapleHome()) => join(home, "hook-pairings.json");

function observations(home = stapleHome()): Observation[] {
  if (!existsSync(file(home))) return [];
  const rows = observation.array().parse(JSON.parse(readFileSync(file(home), "utf8")));
  const now = Date.now();
  return rows
    .map((row) => (row.pair && now >= row.pair.expires ? { ...row, pair: null } : row))
    .filter((row) => {
      const provider = HOOK_PROVIDERS[row.provider];
      const kept = row.pair !== null || now - row.seen < (row.attempts.length > 0 ? CONNECTED : FRESH);
      return kept && provider !== undefined && installation(provider, row.installation, "assist", home) !== null;
    });
}

/** How long a writer waits its turn: a holder needs milliseconds, and a comment or a stop must not hang on a stuck one. */
const LOCK_TRIES = 40;
const LOCK_WAIT_MS = 25;

/**
 * One writer at a time, across every workspace on this machine, for whatever decides which
 * attempt a session belongs to. That check reads the other workspaces' attempts, so it holds
 * only while the write it allows and the presence index after it are inside the lock too.
 */
export function withSessionLock<T>(fn: () => T): T {
  const lock = file() + ".lock";
  let release = acquireLockFile(lock, Date.now());
  for (let tries = 1; !release; tries += 1) {
    if (tries >= LOCK_TRIES) throw new StapleError("conflict", "Pairing is busy. Check session status again.");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS);
    release = acquireLockFile(lock, Date.now());
  }
  try {
    return fn();
  } finally {
    release();
  }
}

/** Serialize pairing choices across workspaces, including unpair vs a delayed callback. */
function edit<T>(fn: (rows: Observation[]) => T): T {
  return withSessionLock(() => {
    const rows = observations();
    const result = fn(rows);
    const linked = (row: Observation) => row.pair !== null || row.attempts.length > 0;
    const recent = rows
      .filter((row) => !linked(row))
      .sort((a, b) => b.seen - a.seen)
      .slice(0, 32);
    writeFileAtomic(file(), JSON.stringify([...rows.filter(linked), ...recent]));
    return result;
  });
}

export function recentSessions(id: string, home = stapleHome()) {
  return observations(home)
    .filter((row) => row.installation === id && (row.pair !== null || Date.now() - row.seen < LIFETIME))
    .map((row) => ({
      code: row.ref.slice(-8),
      seen: new Date(row.seen).toISOString(),
      paired: !!row.pair,
      connected: row.attempts.length > 0,
      reminders: row.pair?.reminders ?? false,
    }));
}

export function pairHook(
  provider: HookProvider,
  choice: { session?: string; code?: string },
  target?: { store: WorkspaceStore; ref: string; actor: string; remind: boolean },
) {
  if (!choice.session && !choice.code)
    throw new StapleError("validation", "Choose --session ID or --code from run hook status. A directory cannot identify a session.");
  if (choice.code && (choice.session || !/^[a-f0-9]{8}$/.test(choice.code))) throw new StapleError("validation", "Choose one exact session code.");
  return edit((rows) => {
    const name = provider.harness;
    const matches = rows.filter(
      (row) => row.provider === provider.name && (choice.session ? row.ref === sessionRefOf(name, choice.session) : row.ref.slice(-8) === choice.code),
    );
    const row = matches[0];
    if (!row || matches.some(item => item.ref !== row.ref) || (target && matches.length !== 1))
      throw new StapleError("conflict", "No unique verified session. Check the assist hook, end a turn, then select a session.");
    const code = row.ref.slice(-8);
    if (!target) {
      for (const item of matches) item.pair = null;
      return { code, paired: false };
    }
    const { store, actor, ref, remind } = target;
    const db = databaseFile(store.db);
    const live = store.hookTarget(ref, actor);
    const current = store.attemptSummary(live.issueId).current!;
    if (!db || Date.now() - row.seen >= FRESH || row.seen < Date.parse(current.startedAt)) {
      throw new StapleError("conflict", "End a turn in this session after checkout, then pair within 15 minutes.");
    }
    if (
      rows.some(
        (other) =>
          other.pair &&
          (other === row
            ? other.pair.db !== db || other.pair.attemptId !== live.attemptId || other.pair.runId !== live.runId
            : other.pair.attemptId === live.attemptId),
      )
    ) {
      throw new StapleError("conflict", "Session or attempt already paired. Unpair explicitly first.");
    }
    const attached = store.attachHookSession(live, { harness: name, sessionRef: row.ref, model: row.model, observedBinding: row.binding ?? null });
    row.pair = { ...live, db, expires: Date.now() + LIFETIME, reminders: remind, repeats: row.pair?.repeats ?? 0 };
    return { code, paired: true, attached, reminders: remind, expiresAt: new Date(row.pair.expires).toISOString() };
  });
}

const quiet: HookVerdict = { action: "allow", why: "unbound", message: null };

/** What one Stop adds to the session's record; null for an event that is not a person's session ending a turn. */
function stopOf(provider: HookProvider, event: StopEvent, reportedModel: unknown) {
  if (!provider.assistDelivery || event.subagent || !event.session || process.env.STAPLE_RUN_TICKET) return null;
  const ref = sessionRefOf(provider.harness, event.session);
  const model = typeof reportedModel === "string" && !reportedModel.includes(event.session) &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(reportedModel) ? reportedModel : undefined;
  let attempts: string[] | undefined;
  try {
    attempts = openWorkersOfSession(stapleHome(), ref);
  } catch {
    // The index is unreadable for now: keep what the last Stop connected.
  }
  return { ref, model, binding: observedBinding(provider.harness), seen: Date.now(), ...(attempts ? { attempts } : {}) };
}

function observe(rows: Observation[], provider: HookProvider, id: string, stop: NonNullable<ReturnType<typeof stopOf>>): Observation {
  const known = rows.find((item) => item.installation === id && item.ref === stop.ref);
  if (known) return Object.assign(known, stop);
  const row: Observation = { attempts: [], ...stop, provider: provider.name, installation: id, pair: null };
  rows.push(row);
  return row;
}

/** Record a Stop another decision has already answered (a bound run's), so its session still reads as connected. */
export function recordStop(provider: HookProvider, id: string, event: StopEvent, reportedModel?: unknown): void {
  const stop = stopOf(provider, event, reportedModel);
  if (stop) edit((rows) => observe(rows, provider, id, stop));
}

export function assistStop(provider: HookProvider, id: string, event: StopEvent, limits: HookLimits, reportedModel?: unknown): HookVerdict {
  const stop = stopOf(provider, event, reportedModel);
  if (!stop) return quiet;
  return edit((rows) => {
    const row = observe(rows, provider, id, stop);
    const pair = row.pair;
    if (!pair) return quiet;
    const db = openSqlite(pair.db, { readOnly: true });
    try {
      const store = new WorkspaceStore(db, "", "");
      if (pair.runId && store.runs().get(pair.runId).state === "paused") return quiet;
      const current = store.attemptSummary(pair.issueId).current;
      if (current?.id === pair.attemptId && current.state === "paused") return quiet;
      const target = store.hookTarget(pair.issueId, pair.actor);
      if (target.attemptId !== pair.attemptId || target.runId !== pair.runId) {
        row.pair = null;
        return quiet;
      }
      if (!pair.reminders) return quiet;
      const standing = holderWorklog(store, pair.issueId, pair.actor);
      if (!event.continuing || !standing?.action) pair.repeats = 0;
      if (!standing?.action || pair.repeats >= Math.min(limits.maxRepeats, limits.maxBlocks)) return quiet;
      pair.repeats++;
      return { action: "block", why: "no_worklog", ref: store.getIssue(pair.issueId).identifier, reason: standing.action };
    } catch (error) {
      if (!(error instanceof StapleError) || !["conflict", "not_found"].includes(error.code)) throw error;
      row.pair = null;
      return quiet;
    } finally {
      db.close();
    }
  });
}

/** The modes of the managed hooks installed for `provider` where this workspace is worked. */
function installedModes(provider: HookProvider, db: string | null): HookMode[] {
  // Without a database file there is no project to look in, only the user's own settings.
  const scopes = db === null ? (["user"] as const) : HOOK_INSTALL_SCOPES;
  const project = db === null ? "" : dirname(dirname(db));
  return scopes
    .map((scope) => provider.settingsPath(scope, project, process.env))
    .map((path) => (path === null ? null : installedMode(provider, path)))
    .filter((mode) => mode !== null);
}

/**
 * The agent session on a ticket's current attempt (its last one once the ticket is let go).
 * An attempt re-claimed from another session is that session's:
 *
 *   - `connected`: the session is known and its stop hook has reported a turn, or it was paired;
 *   - `paused`: connected, with the attempt or its run paused;
 *   - `identified`: the attempt names its session, whose stop has not arrived;
 *   - `observe_only`: it names its session, and that agent's hook only records delivery;
 *   - `unreported`: nobody said which session holds it (a person, or a shell that names none);
 *   - `ended`: the ticket is not held; this was its last session.
 *
 * `assist` says whether a session that is not connected can be: `on` when an assist hook is
 * installed, `off` when the agent supports one, `unsupported` when it does not; null when the
 * state leaves nothing to connect.
 *
 * No raw session or workspace path crosses the UI boundary. Session totals are
 * machine-local and remain separate from the attempt's account budget.
 */
export function taskSession(store: WorkspaceStore, issueId: string, runId?: string) {
  try {
    const { current, last } = store.attemptSummary(issueId);
    const attempt = current ?? last;
    if (!attempt || !attempt.identifier) return undefined;
    const transitions = store.attemptTransitions(attempt.id);
    const latest = latestSessionOf(attempt.harness, transitions);
    if (!current && ((!attempt.harness && !latest) || runId)) return undefined;
    const db = databaseFile(store.db);
    const pairOf = (row: Observation) => (row.pair?.attemptId === attempt.id && row.pair.db === db ? row.pair : null);
    const row = current
      ? observations()
          .filter((r) => pairOf(r) || (r.ref === latest?.sessionRef && r.attempts.includes(current.id)))
          .sort((a, b) => Number(!!pairOf(b)) - Number(!!pairOf(a)) || b.seen - a.seen)[0]
      : undefined;
    const pair = row ? pairOf(row) : null;
    if (runId) {
      const run = store.runs().get(runId);
      const take = run.tickets.find(t => t.issueId === issueId && t.outcome === null);
      if (!take || run.actor !== attempt.agent || attempt.startedAt > take.takenAt || (pair && pair.runId !== runId)) return undefined;
    }
    const ref = row?.ref ?? latest?.sessionRef;
    const refs = [ref, attempt.harness?.sessionRef, ...transitions.filter(t => t.kind === "attempt_session_added").map(t => t.detail.sessionRef)]
      .filter((value): value is string => typeof value === "string");
    const name = latest?.harness ?? attempt.harness?.name;
    const provider = row ? HOOK_PROVIDERS[row.provider]! : name ? providerByHarness(name) : null;
    const paused = () =>
      current?.state !== "running" ||
      store.runs().list({ actor: current.agent }).some((run) => run.state === "paused" && run.tickets.some((t) => t.issueId === issueId && t.outcome === null));
    const modes = current && !row && ref && provider ? installedModes(provider, db) : [];
    const state: "connected" | "paused" | "identified" | "observe_only" | "unreported" | "ended" = !current ? "ended"
      : row ? (paused() ? "paused" : "connected")
      : !ref ? "unreported"
      : modes.length > 0 && modes.every((mode) => mode === "observe") ? "observe_only" : "identified";
    const assist: "on" | "off" | "unsupported" | null = state !== "identified" && state !== "observe_only" ? null
      : !provider?.assistDelivery ? "unsupported"
      : modes.includes("assist") ? "on" : "off";
    return {
      provider: provider?.label ?? name ?? null,
      model: row?.model ?? (ref !== undefined && ref === latest?.sessionRef ? latest.model : null) ??
        (ref !== undefined && ref === attempt.harness?.sessionRef ? attempt.harness.model : null) ?? null,
      code: ref?.slice(-8) ?? null,
      state,
      assist,
      checkpoint: current ? (holderWorklog(store, issueId, current.agent)?.state ?? null) : null,
      reminders: state === "connected" && pair?.reminders === true,
      ref: attempt.identifier,
      seen: row ? new Date(row.seen).toISOString() : null,
      usage: attemptUsage(stapleHome(), attempt, refs),
    };
  } catch {
    // A missing local cache must not prevent opening a ticket or run.
    return undefined;
  }
}
