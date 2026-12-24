/**
 * Codex CLI rollout files (design/execution-telemetry.md, "Codex rollout rules").
 *
 * A rollout is `~/.codex/sessions/YYYY/MM/DD/rollout-<stamp>-<id>.jsonl`. Ingestion reads
 * only the first `session_meta` line's session id, fork marker, CLI version and outer
 * timestamp, model identifiers, numeric usage and rate-limit fields. Prompts,
 * outputs and everything else in the file are never parsed into anything kept.
 *
 * ## Fork-copied history is skipped, and only at the start of the file
 *
 * A rollout whose first `session_meta` carries `payload.forked_from_id` begins with its
 * parent's history copied in, re-stamped at or 1 to 3 ms after the fork instant (the
 * outer `timestamp` of that `session_meta` line). Walking the token-count lines from the
 * first, a line is a copy when either holds:
 *
 *   1. its `rate_limits` (`limit_id`, `primary`, `secondary`, compared whole) equals a
 *      reading stamped BEFORE the fork instant in an ancestor rollout: the parent named
 *      by `forked_from_id` (the tail of every rollout file name), its parent, and so on,
 *      because a fork of a fork copies copies. Ancestor readings after the fork instant
 *      are excluded: the parent keeps running and sees the same account percentages.
 *   2. it follows the previous token-count line (for the first, the fork instant) by no
 *      more than 1,000 ms. A heuristic for copies whose ancestor is missing or trimmed;
 *      it can drop the fork's own first reading, which loses one reading and never
 *      mis-dates one.
 *
 * The walk stops at the first line that passes neither test. Nothing after it is
 * skipped, whatever it matches.
 */
import { readdirSync } from "node:fs";
import { readJsonl } from "../collection/file-cursor.js";
import { requestKeyOf, tokenCount, usageModel, type TokenCounts, type UsageRequest } from "../usage-ledger.js";
import { basename, dirname, join } from "node:path";
import { StapleError } from "../../types.js";
import type { BudgetReading, Confidence, Missing } from "../budget-store.js";
import { addSeconds, epochSecondsToIso, normalizeInstant, sessionRefOf } from "../formats.js";
import { skip, type ParsedItem } from "./types.js";

/** Copies land within this many milliseconds of the previous token-count line. */
export const FORK_BURST_MS = 1000;
/** A fork chain deeper than this is treated as ending: a guard against a cycle of names. */
const MAX_ANCESTOR_DEPTH = 64;

const ROLLOUT_ID = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;

export interface SessionMeta {
  readonly id: string | null;
  readonly forkedFromId: string | null;
  readonly cliVersion: string | null;
  /** The outer `timestamp` of the line, not `payload.timestamp`. */
  readonly timestamp: string | null;
}

export interface RolloutState {
  sessionRef: string | null;
  cliVersion: string | null;
  model: string | null;
  cumulative: TokenCounts | null;
  explicit: boolean;
}

interface TokenCountLine {
  readonly model: string | null;
  readonly counts: TokenCounts | null;
  readonly responseId: string | null;
  readonly timestamp: string | null;
  readonly rateLimits: Record<string, unknown> | null;
}

interface RolloutLines {
  readonly meta: SessionMeta | null;
  readonly tokenCounts: TokenCountLine[];
  readonly model: string | null;
  /** token_count lines that could not be parsed as JSON. */
  readonly unparseable: number;
  /** Bytes up to and including the last newline read: where a later tail read resumes. */
  readonly completeBytes: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function countsOf(value: unknown): TokenCounts | null {
  const u = asRecord(value);
  if (!u) return null;
  const input = tokenCount(u.input_tokens);
  const outputTokens = tokenCount(u.output_tokens);
  const totalTokens = tokenCount(u.total_tokens) ?? (input !== null && outputTokens !== null ? input + outputTokens : null);
  if (totalTokens === null) return null;
  const cacheReadTokens = tokenCount(u.cached_input_tokens ?? u.cache_read_input_tokens);
  const cacheWriteTokens = tokenCount(u.cache_write_input_tokens);
  return {
    inputTokens: input === null ? null : Math.max(0, input - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0)),
    outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens: tokenCount(u.reasoning_output_tokens),
  };
}

/** A counter drop establishes a new baseline. The reset itself has no attributable delta. */
function delta(current: TokenCounts, previous: TokenCounts | null): TokenCounts | null {
  if (!previous) return current;
  const difference = (key: keyof TokenCounts) => current[key] === null || previous[key] === null
    ? null : Math.max(0, current[key] - previous[key]);
  const totalTokens = difference("totalTokens");
  if (!totalTokens) return null;
  return { totalTokens, inputTokens: difference("inputTokens"), outputTokens: difference("outputTokens"),
    cacheReadTokens: difference("cacheReadTokens"), cacheWriteTokens: difference("cacheWriteTokens"),
    reasoningTokens: difference("reasoningTokens") };
}

function readRollout(path: string, from: CodexTailOptions["from"] = null): RolloutLines {
  const { text, completeBytes } = readJsonl(path, from?.offset ?? 0, !from);
  let meta: SessionMeta | null = null;
  let model = from?.state.model ?? null;
  const tokenCounts: TokenCountLine[] = [];
  let unparseable = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A line being written when the file was read, or damaged. Only a token-count
      // line matters, and one that cannot be parsed is reported, never guessed at.
      if (line.includes('"token_count"')) unparseable += 1;
      continue;
    }
    const record = asRecord(parsed);
    if (record === null) continue;
    const payload = asRecord(record.payload);
    if (record.type === "session_meta" && meta === null && payload !== null) {
      meta = {
        id: typeof payload.id === "string" ? payload.id : null,
        forkedFromId: typeof payload.forked_from_id === "string" && payload.forked_from_id !== "" ? payload.forked_from_id : null,
        cliVersion: usageModel(payload.cli_version),
        timestamp: normalizeInstant(record.timestamp),
      };
      continue;
    }
    if (record.type === "turn_context") model = usageModel(payload?.model) ?? model;
    const timestamp = normalizeInstant(record.timestamp);
    if (record.type === "event_msg" && payload?.type === "token_count") {
      const info = asRecord(payload.info);
      tokenCounts.push({ timestamp, rateLimits: asRecord(payload.rate_limits), model: usageModel(info?.model) ?? model,
        counts: countsOf(info?.total_token_usage), responseId: null });
    }
    const usage = record.type === "token_usage_record" ? payload ?? record :
      payload?.type === "token_usage_record" ? payload : asRecord(payload?.token_usage_record ?? asRecord(payload?.info)?.token_usage_record);
    if (usage && typeof usage.response_id === "string" && usage.response_id) {
      const counts = countsOf(usage.usage ?? usage.token_usage ?? usage);
      if (counts) tokenCounts.push({ timestamp, rateLimits: null, model: usageModel(usage.model) ?? model,
        counts, responseId: usage.response_id });
    }
  }
  return { meta, model, tokenCounts, unparseable, completeBytes };
}

/** Keys sorted at every level, so two equal objects serialize equally. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  const record = asRecord(value);
  if (record === null) return value;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key])]));
}

/** The whole of what "compared whole" compares: `limit_id`, `primary`, `secondary`. */
function contentKey(rateLimits: Record<string, unknown>): string {
  return JSON.stringify([rateLimits.limit_id ?? null, canonical(rateLimits.primary ?? null), canonical(rateLimits.secondary ?? null)]);
}

/**
 * The nearest directory named `sessions` above a rollout, or null. Used only when no
 * binding names the Codex home: an arbitrary directory is never walked for ancestors.
 */
export function sessionsRootOf(file: string): string | null {
  let dir = dirname(file);
  for (;;) {
    if (["sessions", "archived_sessions"].includes(basename(dir))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Every rollout file under `root`, by the id its name ends with. */
function indexRollouts(root: string): Map<string, string> {
  const index = new Map<string, string>();
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const match = ROLLOUT_ID.exec(entry.name);
        if (match && entry.name.startsWith("rollout-")) index.set(match[1]!, path);
      }
    }
  };
  walk(root);
  walk(join(dirname(root), basename(root) === "sessions" ? "archived_sessions" : "sessions"));
  return index;
}

/**
 * The readings stamped before `forkInstant` in every ancestor of a fork that can be
 * found, as content keys. A missing ancestor ends the chain; the burst rule still runs.
 */
function preForkAncestorContent(forkedFromId: string, forkInstant: string, root: string): Set<string> {
  const index = indexRollouts(root);
  const seen = new Set<string>();
  const content = new Set<string>();
  const cutoff = Date.parse(forkInstant);
  let next: string | null = forkedFromId;
  while (next !== null && !seen.has(next) && seen.size < MAX_ANCESTOR_DEPTH) {
    seen.add(next);
    const path = index.get(next);
    if (path === undefined) break;
    const ancestor = readRollout(path);
    for (const line of ancestor.tokenCounts) {
      if (line.timestamp === null || Date.parse(line.timestamp) >= cutoff) continue;
      if (line.rateLimits) content.add(contentKey(line.rateLimits));
      if (line.responseId) content.add(line.responseId);
      else if (line.counts && !line.rateLimits) content.add(JSON.stringify(line.counts));
    }
    next = ancestor.meta?.forkedFromId ?? null;
  }
  return content;
}

/**
 * How many leading token-count lines are fork copies. Zero for a file that is not a
 * fork. The walk stops at the first line neither test marks.
 */
function leadingCopyCount(rollout: RolloutLines, sessionsRoot: string | null): number {
  const meta = rollout.meta;
  if (meta === null || meta.forkedFromId === null || meta.timestamp === null) return 0;
  // No sessions tree to look in: the opening burst is the only test.
  const ancestors = sessionsRoot === null ? new Set<string>() : preForkAncestorContent(meta.forkedFromId, meta.timestamp, sessionsRoot);
  let previous = Date.parse(meta.timestamp);
  let count = 0;
  for (const line of rollout.tokenCounts) {
    const at = line.timestamp === null ? Number.NaN : Date.parse(line.timestamp);
    const contentMatch = ancestors.has(line.responseId ?? (line.rateLimits ? contentKey(line.rateLimits) : JSON.stringify(line.counts)));
    const inBurst = Number.isFinite(at) && at - previous <= FORK_BURST_MS;
    if (!contentMatch && !inBurst) break;
    count += 1;
    if (Number.isFinite(at)) previous = at;
  }
  return count;
}

/** One sub-limit (`primary` or `secondary`) of a token-count line as a reading. */
function subLimitReading(input: {
  readonly rateLimits: Record<string, unknown>;
  readonly position: "primary" | "secondary";
  readonly observedAt: string;
  readonly sessionRef: string | null;
  readonly harnessVersion: string | null;
}): ParsedItem {
  const { rateLimits, position, observedAt } = input;
  const limitId = typeof rateLimits.limit_id === "string" && rateLimits.limit_id !== "" ? rateLimits.limit_id.toLowerCase() : null;
  // Positional keys are never renamed to five_hour by assumption; the length is its own field.
  const limitKey = `${limitId ?? "unlabelled"}.${position}`;
  const sub = rateLimits[position];
  // The `premium` limit arrives with `primary: null, secondary: null`: no reading.
  if (sub === null || sub === undefined) return skip("not_reported_by_source", limitKey, observedAt);
  const limit = asRecord(sub);
  if (limit === null) return skip("parse_error", limitKey, observedAt);
  const used = limit.used_percent;
  if (used === null || used === undefined) return skip("not_reported_by_source", limitKey, observedAt);
  if (typeof used !== "number" || !Number.isFinite(used)) return skip("parse_error", limitKey, observedAt);

  const missing: Missing = {};
  let resetsAt = epochSecondsToIso(limit.resets_at);
  let resetsAtSource: BudgetReading["resetsAtSource"] = resetsAt === null ? null : "observed_absolute";
  if (resetsAt === null && typeof limit.resets_in_seconds === "number" && Number.isFinite(limit.resets_in_seconds)) {
    // None has been seen. If a build writes one, it is converted at the line's own
    // timestamp, never at ingestion, and marked as converted.
    resetsAt = addSeconds(observedAt, limit.resets_in_seconds);
    resetsAtSource = "derived_from_relative";
  }
  if (resetsAt === null) {
    missing.resetsAt = limit.resets_at === undefined || limit.resets_at === null ? "reset_not_reported" : "parse_error";
  }
  const minutes = limit.window_minutes;
  // Exactly as reported: 299 minutes stays 17,940 seconds, never rounded to 300.
  const windowSeconds = typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? minutes * 60 : null;
  if (windowSeconds === null) missing.windowSeconds = minutes === undefined || minutes === null ? "not_reported_by_source" : "parse_error";
  const planTier = typeof rateLimits.plan_type === "string" && rateLimits.plan_type !== "" ? rateLimits.plan_type : null;
  if (planTier === null) missing.planTier = "not_reported_by_source";
  if (input.sessionRef === null) missing.sessionRef = "not_reported_by_source";

  const oldLine = limitId === null || limit.resets_at === null || limit.resets_at === undefined;
  // medium: an undocumented surface. low: an old unlabelled line, or a converted reset.
  const confidence: Confidence = oldLine || resetsAtSource === "derived_from_relative" ? "low" : "medium";
  return {
    kind: "reading",
    reading: {
      limitKey,
      unit: "percent_of_limit",
      usedPercent: used,
      resetsAt,
      resetsAtSource,
      windowSeconds,
      windowSecondsSource: windowSeconds === null ? null : "observed",
      planTier,
      method: "observed",
      confidence,
      source: { kind: "codex_rollout", harnessVersion: input.harnessVersion, field: `payload.rate_limits.${position}` },
      observedAt,
      observedAtSource: "provider",
      sessionRef: input.sessionRef,
      missing,
    },
  };
}

export interface CodexRolloutOptions {
  /**
   * Where ancestors are looked for: the bound Codex home's `sessions/`. Without one, the
   * nearest `sessions` directory above the file; with neither, no ancestor is read. The
   * tree is indexed once per ingestion, and only for a fork.
   */
  readonly sessionsRoot?: string | null;
}

/** What a scan found beyond its readings, for a caller that will read the file again later. */
export interface RolloutScan {
  readonly items: ParsedItem[];
  readonly requests: UsageRequest[];
  readonly state: RolloutState;
  readonly replaceSession?: string;
  readonly meta: SessionMeta | null;
  readonly completeBytes: number;
  /**
   * Whether the leading run of fork copies is known to have ended inside what was read
   * (or the file is not a fork). Only then can a later read start after `completeBytes`
   * without the copy rule needing the lines before it.
   */
  readonly leadingRunEnded: boolean;
}

export interface CodexTailOptions extends CodexRolloutOptions {
  /**
   * Resume after `offset` (a previous scan's `completeBytes`) with that scan's metadata.
   * Valid only when that scan reported `leadingRunEnded`: every line after it is the
   * session's own, so no copy test applies.
   */
  readonly from?: { readonly offset: number; readonly state: RolloutState } | null;
}

export function parseCodexRollout(file: string, options: CodexRolloutOptions = {}): ParsedItem[] {
  return scanCodexRollout(file, options).items;
}

export function scanCodexRollout(file: string, options: CodexTailOptions = {}): RolloutScan {
  const from = options.from ?? null;
  let rollout: RolloutLines;
  try {
    rollout = readRollout(file, from);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new StapleError("not_found", `No rollout file at ${file}.`);
    if (code === "EISDIR") throw new StapleError("validation", `${file} is a directory; pass one rollout-*.jsonl file.`);
    throw error;
  }
  const meta = rollout.meta;
  const sessionRef = from?.state.sessionRef ?? (meta?.id ? sessionRefOf("codex", meta.id) : null);
  const harnessVersion = from?.state.cliVersion ?? meta?.cliVersion ?? null;
  const copies = from !== null ? 0 : leadingCopyCount(rollout, options.sessionsRoot !== undefined ? options.sessionsRoot : sessionsRootOf(file));
  const isFork = meta !== null && meta.forkedFromId !== null;
  const leadingRunEnded = from !== null || !isFork || copies < rollout.tokenCounts.length;

  // Some builds emit both per-response records and cumulative token_count mirrors.
  // On the first explicit record, reproject the session once to retire synthetic deltas.
  const explicit = from?.state.explicit || rollout.tokenCounts.some((line, i) => i >= copies && line.responseId && line.timestamp);
  if (from && explicit && !from.state.explicit) return scanCodexRollout(file, { sessionsRoot: options.sessionsRoot });
  const requests: UsageRequest[] = [];
  let cumulative = from?.state.cumulative ?? null;
  const items: ParsedItem[] = [];
  for (let i = 0; i < rollout.unparseable; i += 1) items.push(skip("parse_error", null, null));
  rollout.tokenCounts.forEach((line, index) => {
    const previous = cumulative;
    if (line.responseId === null && line.counts) cumulative = line.counts;
    if (index < copies) {
      // Skipped, not deduplicated: a copied line never reaches the dedup key.
      items.push(skip("fork_copied", null, line.timestamp));
      return;
    }
    if (line.timestamp === null) {
      items.push(skip("parse_error", null, null));
      return;
    }
    if (sessionRef && line.counts) {
      const counts = line.responseId ? line.counts : explicit || (isFork && !previous) ? null : delta(line.counts, previous);
      if (counts) requests.push({
        ...counts, harness: "codex", sessionRef, model: line.model, observedAt: line.timestamp, source: "codex_rollout",
        requestKey: requestKeyOf("codex", sessionRef, line.responseId ?? `cumulative:${line.timestamp}:${line.counts.totalTokens}`),
      });
    }
    if (line.responseId) return;
    if (line.rateLimits === null) {
      items.push(skip("not_reported_by_source", null, line.timestamp));
      return;
    }
    for (const position of ["primary", "secondary"] as const) {
      items.push(subLimitReading({ rateLimits: line.rateLimits, position, observedAt: line.timestamp, sessionRef, harnessVersion }));
    }
  });
  return {
    items, meta, requests, completeBytes: rollout.completeBytes, leadingRunEnded,
    state: { sessionRef, cliVersion: harnessVersion, model: rollout.model, cumulative, explicit },
    replaceSession: !from && sessionRef && requests.length ? sessionRef : undefined,
  };
}
