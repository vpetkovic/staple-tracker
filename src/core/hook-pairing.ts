/** A local pairing authorizes reminders for one exact worker attempt. A callback
 * can read that attempt, never select a new one or call run continue. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { installation, installationId } from "./hook-installation.js";
import { databaseFile } from "./run-attachment.js";
import type { HookLimits, HookVerdict, StopEvent } from "./run-hook.js";
import { HOOK_PROVIDERS, type HookProvider } from "./run-hook-providers.js";
import { openSqlite } from "./sqlite.js";
import { WorkspaceStore } from "./store.js";
import { acquireLockFile } from "./telemetry/collection/codex-collect.js";
import { observedBinding } from "./telemetry/attempts.js";
import { sessionRefOf } from "./telemetry/formats.js";
import { StapleError } from "./types.js";
import { holderWorklog } from "./worklog-standing.js";

const FRESH = 15 * 60_000;
const LIFETIME = 24 * 60 * 60_000;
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
  provider: z.enum(["claude", "codex"]),
  installation: installationId,
  model: z.string().optional(),
  binding: z.string().nullable().optional(),
  ref: z.string().regex(/^[a-f0-9]{16}$/),
  seen: z.number(),
  pair: pairing.nullable(),
});
type Observation = z.infer<typeof observation>;
const harness = (name: string) => (name === "claude" ? "claude_code" : name);
const file = () => join(stapleHome(), "hook-pairings.json");

function observations(): Observation[] {
  if (!existsSync(file())) return [];
  const rows = observation.array().parse(JSON.parse(readFileSync(file(), "utf8")));
  const now = Date.now();
  return rows.filter(
    (row) => (row.pair ? now < row.pair.expires : now - row.seen < FRESH) && installation(HOOK_PROVIDERS[row.provider]!, row.installation, "assist"),
  );
}

/** Serialize pairing choices across workspaces, including unpair vs a delayed callback. */
function edit<T>(fn: (rows: Observation[]) => T): T {
  const lock = file() + ".lock";
  if (!acquireLockFile(lock, Date.now())) throw new StapleError("conflict", "Pairing is busy. Check session status again.");
  try {
    const rows = observations();
    const result = fn(rows);
    const paired = rows.filter((r) => r.pair);
    const recent = rows
      .filter((r) => !r.pair)
      .sort((a, b) => b.seen - a.seen)
      .slice(0, 32);
    writeFileAtomic(file(), JSON.stringify([...paired, ...recent]));
    return result;
  } finally {
    rmSync(lock, { force: true });
  }
}

export function recentSessions(id: string) {
  return observations()
    .filter((row) => row.installation === id)
    .map((row) => ({
      code: row.ref.slice(-8),
      seen: new Date(row.seen).toISOString(),
      paired: !!row.pair,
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
    const name = harness(provider.name);
    const matches = rows.filter(
      (row) => row.provider === provider.name && (choice.session ? row.ref === sessionRefOf(name, choice.session) : row.ref.slice(-8) === choice.code),
    );
    const row = matches[0];
    if (!row || matches.some(item => item.ref !== row.ref) || (target && matches.length !== 1))
      throw new StapleError("conflict", "No unique verified session. Check the assist hook, end a turn, then select a session.");
    const code = row.ref.slice(-8);
    if (!target) {
      for (const item of matches) rows.splice(rows.indexOf(item), 1);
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

export function assistStop(provider: HookProvider, id: string, event: StopEvent, limits: HookLimits, reportedModel?: unknown): HookVerdict {
  const name = provider.name;
  if ((name !== "claude" && name !== "codex") || event.subagent || !event.session || process.env.STAPLE_RUN_TICKET) return quiet;
  const model = typeof reportedModel === "string" && !reportedModel.includes(event.session) &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(reportedModel) ? reportedModel : undefined;
  const binding = observedBinding(harness(name));
  const ref = sessionRefOf(harness(name), event.session);
  return edit((rows) => {
    const row = rows.find((item) => item.installation === id && item.ref === ref);
    if (!row) {
      rows.push({ provider: name, installation: id, ref, model, binding, seen: Date.now(), pair: null });
      return quiet;
    }
    row.seen = Date.now();
    row.model = model;
    row.binding = binding;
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

/** No raw session or workspace path crosses the UI boundary. Session totals are
 * machine-local and remain separate from the attempt's account budget. */
export function taskSession(store: WorkspaceStore, issueId: string, runId?: string) {
  try {
    const { current, last } = store.attemptSummary(issueId);
    const attempt = current ?? last;
    if (!attempt || !attempt.identifier || (!current && (!attempt.harness || runId))) return undefined;
    const row = current ? observations().find((r) => r.pair?.attemptId === current.id && r.pair.db === databaseFile(store.db)) : undefined;
    if (runId) {
      const run = store.runs().get(runId);
      const take = run.tickets.find(t => t.issueId === issueId && t.outcome === null);
      if (!take || run.actor !== attempt.agent || attempt.startedAt > take.takenAt || (row && row.pair?.runId !== runId)) return undefined;
    }
    const ref = row?.ref ?? attempt.harness?.sessionRef;
    const info = ref ? store.getAttempt(attempt.id).acpSessions?.find((s) => s.sessionRef === ref) : undefined;
    const provider = row?.provider ?? attempt.harness?.name;
    const active =
      !!row?.pair &&
      (!runId || row.pair.runId === runId) &&
      current?.state === "running" &&
      (!row.pair.runId || store.runs().get(row.pair.runId).state === "active");
    const state: "ended" | "paired" | "paused" | "unpaired" = !current ? "ended" : active ? "paired" : row ? "paused" : "unpaired";
    return {
      provider: provider ? (HOOK_PROVIDERS[provider === "claude_code" ? "claude" : provider]?.label ?? provider) : null,
      model: row?.model ?? (ref === attempt.harness?.sessionRef ? attempt.harness?.model ?? null : null),
      code: ref?.slice(-8) ?? null,
      state,
      checkpoint: current ? (holderWorklog(store, issueId, current.agent)?.state ?? null) : null,
      reminders: active && row?.pair?.reminders === true,
      ref: attempt.identifier,
      seen: row ? new Date(row.seen).toISOString() : null,
      usage: info ? { tokens: info.totalTokens, cost: info.cost, observedAt: info.observedAt } : null,
    };
  } catch {
    // A missing local cache must not prevent opening a ticket or run.
    return undefined;
  }
}
