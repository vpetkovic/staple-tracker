/**
 * One poll of the CLIProxyAPI hubs: for every enabled hub, list its pooled sign-ins, ask
 * each one's provider through the hub (`cliproxy.ts`) and store what it says.
 *
 * ## When it runs
 *
 * `staple budget collect` and the Usage page's Refresh both land here, after the local
 * pollers (`run.ts`). Saving a hub with its management key is the consent to ask that hub,
 * so this does not wait for `telemetry.livePolling` (which is about the sign-ins in
 * `~/.claude` and `~/.codex`). The schedule asks only while budget capture is on; a press
 * of Refresh (`manual`) always asks.
 *
 * ## Cheap and idempotent
 *
 * A hub whose last check succeeded is asked at most once per {@link SCHEDULED_MIN_SECONDS}
 * from the schedule and once per {@link MANUAL_MIN_SECONDS} from Refresh; one whose last
 * check failed is asked again at once, so a corrected key or address shows straight away.
 * An account its provider rate-limited is left alone until the Retry-After has passed.
 * One run at a time (`telemetry/cliproxy.lock`).
 *
 * What was last asked and how it went is kept per hub in `telemetry/cliproxy-state.json`:
 * each account's ref, label, provider and outcome. Never the management key, a provider
 * token, an email or a response body. Each run that asked a hub appends one line to
 * `logs/budget-collect.log`.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../../config/atomic.js";
import { readConfig } from "../../../config/file.js";
import { StapleError } from "../../types.js";
import { proxySourcesOf, type ProxySourceConfig } from "../config.js";
import { acquireLockFile, collectLogPath, rotateLog } from "../collection/codex-collect.js";
import { ingestProxyReadings, type AttemptLinker } from "../ingest.js";
import { findProxySource, hasProxyKey, proxyKeyOf, proxyUrlOf, readProxyKey } from "../proxy-sources.js";
import { PROXY_FAMILIES, discoverProxyAccounts, pollProxyAccount, testProxySource, type ProxyAccount, type ProxyContext, type ProxyTestResult } from "./cliproxy.js";
import { MANUAL_MIN_SECONDS, SCHEDULED_MIN_SECONDS } from "./run.js";
import type { PollFailureCode } from "./types.js";

/** One request to a hub: longer than a provider's own, because the hub makes that call in turn. */
export const PROXY_TIMEOUT_MS = 15_000;
/** How long a rate-limited account is left alone when its provider named no Retry-After. */
const DEFAULT_RETRY_SECONDS = 300;

export interface ProxyPollDeps {
  readonly home: string;
  readonly now?: () => string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly attemptLinker?: AttemptLinker;
}

/**
 * - `ok`: asked, and it reported at least one limit with a window running.
 * - `idle`: asked, and nothing is in use (every limit it reported has no window running).
 * - `error`: the last ask failed; `error` says why.
 * - `unsupported`: a provider whose limits this build cannot read; never asked.
 * - `pending`: listed by the hub and not asked yet.
 */
export type ProxyAccountState = "ok" | "idle" | "error" | "unsupported" | "pending";

export interface ProxyAccountStatus {
  readonly accountRef: string;
  readonly label: string;
  /** The label without the hub's: `Claude #1`, or the hub's own label for the sign-in. Absent in a state file written before it was kept. */
  readonly name?: string;
  /** 1-based place among the hub's accounts of the same provider. Absent in a state file written before it was kept. */
  readonly ordinal?: number;
  /** The ref of the account this one is the same subscription as (signed in twice on the hub), or null. */
  readonly duplicateOf?: string | null;
  /** `claude`, `codex`, `antigravity`, `gemini`, or the hub's own word for one this build cannot read. */
  readonly provider: string;
  readonly status: ProxyAccountState;
  /** Limits the last good ask reported, running or not. */
  readonly limitsCount: number;
  /** Of those, the ones with no window running (nothing used since the last reset). */
  readonly idle: readonly string[];
  readonly error: string | null;
  readonly errorCode: PollFailureCode | null;
  /** The hub is resting this sign-in, usually because its quota ran out. */
  readonly unavailable: boolean;
  readonly lastAttemptAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly retryAt: string | null;
}

/** A hub as every read shows it. `hasKey` is all that is ever said about its key. */
export interface ProxySourceStatus {
  readonly id: string;
  readonly kind: "cliproxy";
  readonly label: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly hasKey: boolean;
  readonly lastCheckedAt: string | null;
  readonly lastSuccessAt: string | null;
  /** Why the hub itself could not be asked the last time; null when it answered or was never asked. */
  readonly lastError: string | null;
  readonly lastErrorCode: PollFailureCode | null;
  readonly accounts: readonly ProxyAccountStatus[];
}

/**
 * - `polled`: the hub answered its list and each account was asked (some may have failed).
 * - `failed`: the hub could not be asked; `message` says why.
 * - `fresh`: not asked, its last check was too recent.
 * - `busy`: not asked, another run holds the lock.
 */
export type ProxyOutcomeKind = "polled" | "failed" | "fresh" | "busy";

export interface ProxySourceOutcome {
  readonly id: string;
  readonly label: string;
  readonly outcome: ProxyOutcomeKind;
  /** Accounts asked in this run. */
  readonly accounts: number;
  /** Of those, how many could not be read. */
  readonly accountsFailed: number;
  readonly readingsAdded: number;
  readonly message: string | null;
}

export interface ProxyRun {
  readonly at: string;
  /** False when the schedule ran with capture off: nothing was read or asked. */
  readonly enabled: boolean;
  readonly skippedReason: "capture_disabled" | null;
  readonly outcomes: readonly ProxySourceOutcome[];
  /** Every configured hub as it stands after the run. */
  readonly sources: readonly ProxySourceStatus[];
  /** Hubs that were asked and answered. */
  readonly refreshedCount: number;
  readonly readingsAdded: number;
}

interface StateEntry {
  /** The address these facts are about: a hub moved to another address starts over. */
  readonly url: string;
  readonly lastCheckedAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly error: { readonly code: PollFailureCode; readonly message: string } | null;
  readonly accounts: readonly ProxyAccountStatus[];
}

interface ProxyState {
  readonly version: 1;
  readonly sources: Readonly<Record<string, StateEntry>>;
}

export function proxyStatePath(home: string): string {
  return join(home, "telemetry", "cliproxy-state.json");
}

function proxyLockPath(home: string): string {
  return join(home, "telemetry", "cliproxy.lock");
}

function readState(home: string): ProxyState {
  try {
    const parsed = JSON.parse(readFileSync(proxyStatePath(home), "utf8")) as Partial<ProxyState>;
    if (parsed?.version === 1 && parsed.sources !== null && typeof parsed.sources === "object") return { version: 1, sources: parsed.sources };
  } catch {
    // Absent or damaged: every hub is simply due.
  }
  return { version: 1, sources: {} };
}

/** A hub's stored facts, when they are about the address it has now. */
function entryFor(state: ProxyState, source: ProxySourceConfig): StateEntry | null {
  const entry = state.sources[source.id];
  return entry !== undefined && entry.url === source.url && Array.isArray(entry.accounts) ? entry : null;
}

function statusOf(home: string, source: ProxySourceConfig, entry: StateEntry | null): ProxySourceStatus {
  return {
    id: source.id,
    kind: "cliproxy",
    label: source.label,
    url: source.url,
    enabled: source.enabled,
    hasKey: hasProxyKey(home, source.id),
    lastCheckedAt: entry?.lastCheckedAt ?? null,
    lastSuccessAt: entry?.lastSuccessAt ?? null,
    lastError: entry?.error?.message ?? null,
    lastErrorCode: entry?.error?.code ?? null,
    accounts: withNames(source, entry?.accounts ?? []),
  };
}

/**
 * Every account with its `name` and `ordinal`. A state file written before they were kept has
 * only the combined label: the name is that label less the hub's, and the ordinal is the
 * account's place among its provider's in the stored order (the order they were named in).
 */
function withNames(source: ProxySourceConfig, accounts: readonly ProxyAccountStatus[]): ProxyAccountStatus[] {
  const seen = new Map<string, number>();
  return accounts.map((account) => {
    const n = (seen.get(account.provider) ?? 0) + 1;
    seen.set(account.provider, n);
    const prefix = `${source.label} · `;
    const name = account.name ?? (account.label.startsWith(prefix) ? account.label.slice(prefix.length) : account.label);
    return { ...account, name, ordinal: account.ordinal ?? n };
  });
}

/** Every configured hub with its last check. Reads config.json and the state file; it asks nobody. */
export function proxySourcesStatus(home: string): ProxySourceStatus[] {
  const state = readState(home);
  return proxySourcesOf(readConfig(home).config.telemetry).map((source) => statusOf(home, source, entryFor(state, source)));
}

const ageMs = (now: string, then: string | null): number => (then === null ? Number.POSITIVE_INFINITY : Date.parse(now) - Date.parse(then));

/** One account of one hub: asked (unless unsupported or deferred) and stored. */
async function pollAccount(
  source: ProxySourceConfig,
  key: string,
  account: ProxyAccount,
  previous: ProxyAccountStatus | undefined,
  v8: boolean,
  manual: boolean,
  context: ProxyContext,
  deps: ProxyPollDeps,
): Promise<{ status: ProxyAccountStatus; asked: boolean; stored: number }> {
  const base = {
    accountRef: account.accountRef,
    label: account.label,
    name: account.name,
    ordinal: account.ordinal,
    duplicateOf: account.duplicateOf,
    provider: account.provider,
    unavailable: account.unavailable,
    limitsCount: previous?.limitsCount ?? 0,
    idle: previous?.idle ?? [],
    lastAttemptAt: previous?.lastAttemptAt ?? null,
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    retryAt: null,
  };
  if (account.family === null) {
    return { status: { ...base, status: "unsupported", limitsCount: 0, idle: [], error: null, errorCode: null }, asked: false, stored: 0 };
  }
  if (previous?.retryAt != null && ageMs(context.now(), previous.retryAt) < 0) return { status: { ...previous, label: account.label, name: account.name, ordinal: account.ordinal, duplicateOf: account.duplicateOf, unavailable: account.unavailable }, asked: false, stored: 0 };
  const attemptAt = context.now();
  const failed = (code: PollFailureCode | null, message: string, retryAt: string | null = null): { status: ProxyAccountStatus; asked: boolean; stored: number } => ({
    status: { ...base, status: "error", error: message, errorCode: code, lastAttemptAt: attemptAt, retryAt },
    asked: true,
    stored: 0,
  });
  let result;
  try {
    result = await pollProxyAccount(source, key, account, context, v8);
  } catch {
    // Written never to throw; if it does, its error is not quoted (it could hold the key).
    return failed("unexpected_response", `${account.label}: the check failed unexpectedly, so no reading was stored.`);
  }
  if (!result.ok) {
    const retryAt = result.code === "rate_limited" ? new Date(Date.parse(attemptAt) + (result.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS) * 1000).toISOString() : null;
    return failed(result.code, result.message, retryAt);
  }
  let stored: number;
  try {
    stored = ingestProxyReadings(
      { sourceId: source.id, provider: PROXY_FAMILIES[account.family].provider, accountRef: account.accountRef, items: result.items, manual },
      { home: deps.home, now: context.now, attemptLinker: deps.attemptLinker },
    ).storedCount;
  } catch (error) {
    // Capture or the hub changed while it was being asked: the store's own sentence, which holds no secret.
    return failed(null, error instanceof StapleError ? error.message : `${account.label}: the reading could not be stored.`);
  }
  const readings = result.items.filter((item) => item.kind === "reading").length;
  return {
    status: {
      ...base,
      status: readings === 0 && result.idle.length > 0 ? "idle" : "ok",
      limitsCount: readings + result.idle.length,
      idle: [...result.idle],
      error: null,
      errorCode: null,
      lastAttemptAt: attemptAt,
      lastSuccessAt: attemptAt,
    },
    asked: true,
    stored,
  };
}

/**
 * Ask every due hub once. `manual`: a press of Refresh (asks with capture off, and sooner).
 * `id` narrows the run to one hub. Never throws for a hub or a provider: each failure is
 * that hub's or that account's outcome.
 */
export async function runProxyPollers(options: { readonly manual?: boolean; readonly id?: string }, deps: ProxyPollDeps): Promise<ProxyRun> {
  const now = deps.now ?? (() => new Date().toISOString());
  const at = now();
  const manual = options.manual === true;
  const telemetry = readConfig(deps.home).config.telemetry;
  const done = (enabled: boolean, outcomes: readonly ProxySourceOutcome[]): ProxyRun => ({
    at,
    enabled,
    skippedReason: enabled ? null : "capture_disabled",
    outcomes,
    sources: proxySourcesStatus(deps.home),
    refreshedCount: outcomes.filter((outcome) => outcome.outcome === "polled").length,
    readingsAdded: outcomes.reduce((sum, outcome) => sum + outcome.readingsAdded, 0),
  });
  const due = proxySourcesOf(telemetry).filter((source) => source.enabled && (options.id === undefined || source.id === options.id));
  if (due.length === 0) return done(true, []);
  if (!manual && !telemetry.budgetCapture) return done(false, []);

  const outcomeOf = (source: ProxySourceConfig, outcome: ProxyOutcomeKind, patch: Partial<ProxySourceOutcome> = {}): ProxySourceOutcome => ({
    id: source.id,
    label: source.label,
    outcome,
    accounts: 0,
    accountsFailed: 0,
    readingsAdded: 0,
    message: null,
    ...patch,
  });
  if (!acquireLockFile(proxyLockPath(deps.home), Date.parse(at))) return done(true, due.map((source) => outcomeOf(source, "busy")));
  try {
    // Read under the lock: a run that finished just before this one took it has written what it asked.
    const state = readState(deps.home);
    const context: ProxyContext = { fetch: deps.fetch ?? globalThis.fetch, now, timeoutMs: deps.timeoutMs ?? PROXY_TIMEOUT_MS };
    const floorMs = (manual ? MANUAL_MIN_SECONDS : SCHEDULED_MIN_SECONDS) * 1000;
    const configured = new Set(proxySourcesOf(telemetry).map((source) => source.id));
    // Hubs since removed are dropped from the file; the rest keep what they had.
    const entries: Record<string, StateEntry> = Object.fromEntries(Object.entries(state.sources).filter(([id]) => configured.has(id)));
    const outcomes = await Promise.all(
      due.map(async (source): Promise<ProxySourceOutcome> => {
        const previous = entryFor(state, source);
        if (previous !== null && previous.error === null && ageMs(at, previous.lastCheckedAt) < floorMs) return outcomeOf(source, "fresh");
        const checkedAt = now();
        const hubFailed = (code: PollFailureCode, message: string): ProxySourceOutcome => {
          entries[source.id] = { url: source.url, lastCheckedAt: checkedAt, lastSuccessAt: previous?.lastSuccessAt ?? null, error: { code, message }, accounts: previous?.accounts ?? [] };
          return outcomeOf(source, "failed", { message });
        };
        const key = readProxyKey(deps.home, source.id);
        if (key === null) return hubFailed("signed_out", `No management key is saved for the ${source.label} hub. Edit it in Settings and enter the key.`);
        const found = await discoverProxyAccounts(source, key, context);
        if (!found.ok) return hubFailed(found.code, found.message);
        const results = await Promise.all(
          found.accounts.map((account) =>
            pollAccount(source, key, account, previous?.accounts.find((entry) => entry.accountRef === account.accountRef), found.v8, manual, context, deps),
          ),
        );
        entries[source.id] = { url: source.url, lastCheckedAt: checkedAt, lastSuccessAt: checkedAt, error: null, accounts: results.map((result) => result.status) };
        const asked = results.filter((result) => result.asked);
        return outcomeOf(source, "polled", {
          accounts: asked.length,
          accountsFailed: asked.filter((result) => result.status.status === "error").length,
          readingsAdded: results.reduce((sum, result) => sum + result.stored, 0),
        });
      }),
    );
    const asked = outcomes.filter((outcome) => outcome.outcome === "polled" || outcome.outcome === "failed");
    if (asked.length > 0) {
      mkdirSync(join(deps.home, "telemetry"), { recursive: true, mode: 0o700 });
      writeFileAtomic(proxyStatePath(deps.home), `${JSON.stringify({ version: 1, sources: entries })}\n`, { mode: 0o600 });
      const logPath = collectLogPath(deps.home);
      mkdirSync(join(deps.home, "logs"), { recursive: true, mode: 0o700 });
      rotateLog(logPath);
      const line = {
        at,
        cliproxy: asked.map((outcome) => ({
          source: outcome.id,
          outcome: outcome.outcome,
          accounts: outcome.accounts,
          accountsFailed: outcome.accountsFailed,
          storedCount: outcome.readingsAdded,
          ...(outcome.outcome === "failed" ? { failure: entries[outcome.id]?.error?.code } : {}),
        })),
      };
      appendFileSync(logPath, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    }
    return done(true, outcomes);
  } finally {
    rmSync(proxyLockPath(deps.home), { force: true });
  }
}

/**
 * Test a hub's connection: a saved one (`id`, with its saved key unless one is given), or
 * one being typed (`url` and `managementKey`). A saved key is only ever sent to the address
 * it was saved for, so testing another address needs the key typed again. Lists the pooled
 * sign-ins; asks no provider and stores nothing.
 */
export async function testProxyConnection(
  home: string,
  input: { readonly id?: string; readonly url?: unknown; readonly managementKey?: unknown; readonly label?: unknown },
  deps: Omit<ProxyPollDeps, "home" | "attemptLinker"> = {},
): Promise<ProxyTestResult> {
  const saved = input.id === undefined ? null : findProxySource(home, input.id);
  if (input.id !== undefined && saved === null) {
    throw new StapleError("validation", `No CLIProxyAPI hub "${input.id}" is saved on this computer.`, { reason: "unknown_source", field: "id" });
  }
  const url = saved !== null && (input.url === undefined || input.url === null || input.url === "") ? saved.url : proxyUrlOf(input.url);
  let key = proxyKeyOf(input.managementKey);
  if (key === null) {
    if (saved === null) throw new StapleError("validation", "Enter the hub's management key to test it.", { reason: "key_required", field: "managementKey" });
    if (url !== saved.url) {
      throw new StapleError("validation", "The address changed, so enter the management key again: a saved key is only ever sent to the address it was entered for.", {
        reason: "key_required",
        field: "managementKey",
      });
    }
    key = readProxyKey(home, saved.id);
    if (key === null) throw new StapleError("validation", `No management key is saved for the ${saved.label} hub. Enter it to test.`, { reason: "key_required", field: "managementKey" });
  }
  const typed = typeof input.label === "string" && input.label.trim() !== "" ? input.label.trim().slice(0, 40) : null;
  const source = { id: saved?.id ?? "cliproxy-new", label: typed ?? saved?.label ?? new URL(url).host, url };
  return testProxySource(source, key, { fetch: deps.fetch ?? globalThis.fetch, now: deps.now ?? (() => new Date().toISOString()), timeoutMs: deps.timeoutMs ?? PROXY_TIMEOUT_MS });
}
