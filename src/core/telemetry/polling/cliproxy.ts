/**
 * CLIProxyAPI: the limits of every subscription pooled in a hub, read through the hub's
 * Management API with the operator's management key.
 *
 * ## Two steps
 *
 *   1. `GET <hub>/v0/management/auth-files` lists the pooled sign-ins (an older or newer
 *      hub answers 404 there and is asked `GET /v8/management/credentials` instead).
 *   2. For each one, `POST <hub>/v0/management/api-call` has the HUB call the provider's own
 *      usage endpoint. The request carries the literal text `$TOKEN$` where the sign-in
 *      goes; the hub substitutes that account's access token, so no provider token ever
 *      reaches this machine.
 *
 * Claude and Codex answers go through the parsers the local pollers use (`claude.ts`,
 * `codex.ts`), so a hub reading is the same {@link BudgetReading} under the same limit
 * keys. Antigravity and Gemini answer per model (`fetchAvailableModels`); see
 * {@link parseModelQuota} for how that becomes a handful of limits.
 *
 * ## What is kept, and what never is
 *
 * An account is known here by an `accountRef` made from the hub id, the provider family and
 * a short hash of the hub's name for the sign-in: stable, unique among accounts of one
 * provider, and never an email. Its display label is the hub's own label when that is not an
 * email, else "<hub> · <provider> #n". The email, the hub's file name and the account ids
 * are read into memory to build those and dropped.
 *
 * The management key is sent only to the hub it was saved for, redirects are refused so it
 * cannot follow one elsewhere, and a failure carries only a fixed sentence written here:
 * never a response body, a header or an error from the network stack.
 */
import { createHash } from "node:crypto";
import type { ProxySourceConfig } from "../config.js";
import type { BudgetReading } from "../budget-store.js";
import { normalizeInstant } from "../formats.js";
import { skip, type ParsedItem } from "../sources/types.js";
import { CLAUDE_OAUTH_BETA, CLAUDE_USAGE_URL, parseClaudeUsage } from "./claude.js";
import { CODEX_USAGE_URL, parseCodexUsage } from "./codex.js";
import { asRecord, failure, type PollFailure, type PollResult } from "./types.js";

export const ANTIGRAVITY_MODELS_URL = "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";

const AUTH_FILES_PATHS = ["/v0/management/auth-files", "/v8/management/credentials"] as const;
const API_CALL_PATHS = ["/v0/management/api-call", "/v8/management/api-call"] as const;

export type ProxyFamily = "claude" | "codex" | "antigravity" | "gemini";

/** What each family is called, and the provider its readings are stored under. */
export const PROXY_FAMILIES: Readonly<Record<ProxyFamily, { readonly name: string; readonly provider: string }>> = {
  claude: { name: "Claude", provider: "anthropic" },
  codex: { name: "Codex", provider: "openai" },
  antigravity: { name: "Antigravity", provider: "google" },
  gemini: { name: "Gemini", provider: "google" },
};

const FAMILY_ORDER: readonly ProxyFamily[] = ["claude", "codex", "antigravity", "gemini"];

/** The family a hub's provider word belongs to, or null for one whose limits this build cannot read. */
export function proxyFamilyOf(provider: string): ProxyFamily | null {
  const word = provider.trim().toLowerCase();
  if (/^(claude|anthropic)\b/.test(word)) return "claude";
  if (/^(codex|openai|chatgpt)\b/.test(word)) return "codex";
  if (/^antigravity\b/.test(word)) return "antigravity";
  if (/^gemini\b/.test(word)) return "gemini";
  return null;
}

export interface ProxyContext {
  readonly fetch: typeof fetch;
  readonly now: () => string;
  /** How long one request to the hub may take, in milliseconds. */
  readonly timeoutMs: number;
}

/** One pooled sign-in, as far as this machine needs to know it. */
export interface ProxyAccount {
  readonly accountRef: string;
  /** Safe to show and store: never an email. `<hub label> · <name>`. */
  readonly label: string;
  /** The account's own name without the hub's label: the hub's label for the sign-in, else `Claude #1`. */
  readonly name: string;
  /** 1-based place among the hub's accounts of the same provider, in the stable order. */
  readonly ordinal: number;
  /** The family when this build reads it (`claude`), else the hub's own word as a slug. */
  readonly provider: string;
  readonly family: ProxyFamily | null;
  /** What `api-call` selects the sign-in by; null when the hub gave none, so it cannot be asked. */
  readonly authIndex: string | null;
  /** The hub's own status word (`active`, `error`), when it gave one. */
  readonly hubStatus: string | null;
  /** The hub is resting this sign-in (usually: its quota ran out). It is still asked. */
  readonly unavailable: boolean;
  /** In memory only, for the one header that needs it. */
  readonly chatgptAccountId: string | null;
  readonly projectId: string | null;
  /**
   * The ref of an earlier account in the list that is the same subscription signed in again
   * (the same ChatGPT account id for Codex, else the same sign-in email), or null. Its readings
   * are the other's, so a page must not count it as a second allowance. Only the ref is kept.
   */
  readonly duplicateOf: string | null;
}

type HubSource = Pick<ProxySourceConfig, "id" | "label" | "url">;

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : null);

const slug = (value: string, max: number): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");

/** The ChatGPT account id a Codex sign-in names: its own field, or a claim of its id token. Never verified, only read. */
function chatgptAccountIdOf(entry: Record<string, unknown>): string | null {
  for (const holder of [entry, asRecord(entry.metadata), asRecord(entry.attributes)]) {
    if (holder === null) continue;
    const direct = text(holder.chatgpt_account_id) ?? text(holder.account_id);
    if (direct !== null) return direct;
    const idToken = holder.id_token;
    const claims = asRecord(idToken) ?? jwtClaims(idToken);
    const claimed = text(claims?.chatgpt_account_id) ?? text(asRecord(claims?.["https://api.openai.com/auth"])?.chatgpt_account_id);
    if (claimed !== null) return claimed;
  }
  return null;
}

function jwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const payload = token.split(".")[1];
  if (payload === undefined) return null;
  try {
    return asRecord(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

/**
 * The hub's list as accounts: disabled entries dropped, each with its deterministic ref,
 * in a stable order (family, then ref) so "#1" names the same sign-in on every read.
 */
export function proxyAccountsOf(source: HubSource, list: readonly unknown[]): ProxyAccount[] {
  const seen = new Set<string>();
  const drafts = list.flatMap((raw, index) => {
    const entry = asRecord(raw);
    if (entry === null || entry.disabled === true) return [];
    const rawProvider = text(entry.provider) ?? text(entry.type) ?? "unknown";
    const family = proxyFamilyOf(rawProvider);
    const provider = family ?? (slug(rawProvider, 24) || "unknown");
    // The hub's name for the sign-in is the steadiest thing it says about it.
    const identity = text(entry.name) ?? text(entry.id) ?? text(entry.auth_index) ?? text(entry.authIndex) ?? text(entry.email) ?? text(entry.label) ?? `#${index}`;
    const hash = createHash("sha256").update(`${source.id}\u0000${provider}\u0000${identity}`, "utf8").digest("hex").slice(0, 8);
    const accountRef = `${source.id}-${slug(provider, 11) || "unknown"}-${hash}`;
    if (seen.has(accountRef)) return [];
    seen.add(accountRef);
    const own = text(entry.label);
    return [
      {
        accountRef,
        provider,
        family,
        ownLabel: own !== null && !own.includes("@") ? own.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 48) : null,
        authIndex: text(entry.auth_index) ?? text(entry.authIndex) ?? text(entry.id),
        hubStatus: text(entry.status) === null ? null : slug(text(entry.status)!, 24) || null,
        unavailable: entry.unavailable === true,
        chatgptAccountId: family === "codex" ? chatgptAccountIdOf(entry) : null,
        // In memory only, to spot the same subscription signed in twice; never kept or shown.
        subscription: (family === "codex" ? chatgptAccountIdOf(entry) : null) ?? text(entry.email)?.toLowerCase() ?? null,
        projectId: text(entry.project_id) ?? text(entry.projectId) ?? text(asRecord(entry.metadata)?.project_id),
      },
    ];
  });
  const rank = (family: ProxyFamily | null): number => (family === null ? FAMILY_ORDER.length : FAMILY_ORDER.indexOf(family));
  drafts.sort((a, b) => rank(a.family) - rank(b.family) || (a.provider === b.provider ? (a.accountRef < b.accountRef ? -1 : 1) : a.provider < b.provider ? -1 : 1));
  const ordinal = new Map<string, number>();
  const firstOf = new Map<string, string>();
  return drafts.map(({ ownLabel, subscription, ...account }): ProxyAccount => {
    const n = (ordinal.get(account.provider) ?? 0) + 1;
    ordinal.set(account.provider, n);
    const same = subscription === null ? undefined : `${account.provider}\u0000${subscription}`;
    const duplicateOf = same === undefined ? null : (firstOf.get(same) ?? null);
    if (same !== undefined && duplicateOf === null) firstOf.set(same, account.accountRef);
    const family = account.family === null ? account.provider : PROXY_FAMILIES[account.family].name;
    const name = ownLabel ?? `${family} #${n}`;
    return { ...account, label: `${source.label} · ${name}`, name, ordinal: n, duplicateOf };
  });
}

/**
 * One request to the hub's Management API, trying each path until one is not a 404, with
 * the failures worded once. The body is parsed only on 200 and never quoted back.
 */
async function hubRequest(
  context: ProxyContext,
  source: HubSource,
  key: string,
  paths: readonly string[],
  init: { readonly method: "GET" | "POST"; readonly body?: string },
): Promise<{ ok: true; body: unknown; path: string } | PollFailure> {
  const hub = `The ${source.label} hub`;
  for (const path of paths) {
    let response: Response;
    try {
      response = await context.fetch(`${source.url}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${key}`,
          "X-Management-Key": key,
          Accept: "application/json",
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: init.body,
        // A redirect would carry the management key to another host.
        redirect: "error",
        signal: AbortSignal.timeout(context.timeoutMs),
      });
    } catch (error) {
      const kind = (error as { name?: string } | null)?.name;
      if (kind === "TimeoutError" || kind === "AbortError") return failure("timeout", `${hub} didn't answer within ${Math.round(context.timeoutMs / 1000)} seconds.`);
      return failure("network", `We couldn't reach ${hub.replace(/^The/, "the")} at ${source.url} from this computer. Check the address and that the hub is running.`);
    }
    if (response.status === 404) continue;
    if (response.status === 401 || response.status === 403) {
      return failure("rejected", `${hub} turned down the management key, or doesn't allow remote management. Check the key and the hub's remote-management settings.`);
    }
    if (response.status === 429) return failure("rate_limited", `${hub} asked us to check less often. We'll wait and try again.`);
    if (!response.ok) return failure("provider_error", `${hub} answered with an error (HTTP ${response.status}).`);
    try {
      return { ok: true, body: await response.json(), path };
    } catch {
      return failure("unexpected_response", `${hub} answered in a form we don't recognise. Is this a CLIProxyAPI address?`);
    }
  }
  return failure("unexpected_response", `${hub} has no Management API at ${source.url}. Is this a CLIProxyAPI address, with a management key set on the hub?`);
}

export interface ProxyDiscovery {
  readonly ok: true;
  readonly accounts: readonly ProxyAccount[];
  /** The hub answered on its newer paths, so `api-call` is tried there first. */
  readonly v8: boolean;
}

/** Step 1: the hub's pooled sign-ins. */
export async function discoverProxyAccounts(source: HubSource, key: string, context: ProxyContext): Promise<ProxyDiscovery | PollFailure> {
  const answer = await hubRequest(context, source, key, AUTH_FILES_PATHS, { method: "GET" });
  if (!answer.ok) return answer;
  const record = asRecord(answer.body);
  const list = Array.isArray(answer.body) ? answer.body : Array.isArray(record?.files) ? record.files : Array.isArray(record?.credentials) ? record.credentials : null;
  if (list === null) return failure("unexpected_response", `The ${source.label} hub answered without its list of sign-ins. Is this a CLIProxyAPI address?`);
  return { ok: true, accounts: proxyAccountsOf(source, list), v8: answer.path !== AUTH_FILES_PATHS[0] };
}

interface UpstreamCall {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly header: Record<string, string>;
  readonly data?: string;
}

/** What the hub is asked to call for an account of this family. `$TOKEN$` is the hub's to fill in. */
function upstreamCall(account: ProxyAccount & { family: ProxyFamily }): UpstreamCall {
  switch (account.family) {
    case "claude":
      return { method: "GET", url: CLAUDE_USAGE_URL, header: { Authorization: "Bearer $TOKEN$", "anthropic-beta": CLAUDE_OAUTH_BETA, Accept: "application/json" } };
    case "codex":
      return {
        method: "GET",
        url: CODEX_USAGE_URL,
        header: { Authorization: "Bearer $TOKEN$", Accept: "application/json", ...(account.chatgptAccountId ? { "ChatGPT-Account-Id": account.chatgptAccountId } : {}) },
      };
    case "antigravity":
    case "gemini":
      return {
        method: "POST",
        url: ANTIGRAVITY_MODELS_URL,
        header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", Accept: "application/json" },
        data: JSON.stringify(account.projectId ? { project: account.projectId } : {}),
      };
  }
}

/** A Retry-After out of the header map `api-call` relays (`{"Retry-After": ["30"]}` or a plain string). */
function relayedRetryAfter(headers: unknown): number | undefined {
  const record = asRecord(headers);
  if (record === null) return undefined;
  const entry = Object.entries(record).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
  const seconds = Number(Array.isArray(entry) ? entry[0] : entry);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : undefined;
}

/** Step 2: one account's limits, asked of its provider by the hub. Never throws. */
export async function pollProxyAccount(source: HubSource, key: string, account: ProxyAccount, context: ProxyContext, v8 = false): Promise<PollResult> {
  if (account.family === null) return failure("unsupported_login", `${account.label}: this build can't read ${account.provider} limits.`);
  if (account.authIndex === null) return failure("unexpected_response", `${account.label}: the hub didn't say how to select this sign-in, so it wasn't asked.`);
  const name = PROXY_FAMILIES[account.family].name;
  const call = upstreamCall({ ...account, family: account.family });
  const answer = await hubRequest(context, source, key, v8 ? [...API_CALL_PATHS].reverse() : API_CALL_PATHS, {
    method: "POST",
    body: JSON.stringify({ authIndex: account.authIndex, ...call }),
  });
  if (!answer.ok) return answer;
  const relayed = asRecord(answer.body);
  const status = Number(relayed?.status_code ?? relayed?.statusCode);
  if (relayed === null || !Number.isInteger(status)) return failure("unexpected_response", `The ${source.label} hub answered ${account.label}'s check in a form we don't recognise.`);
  if (status === 401 || status === 403) {
    return failure("rejected", `${name} turned down the hub's sign-in for ${account.label}. Sign that account in again on the hub.`);
  }
  if (status === 429) return failure("rate_limited", `${name} asked us to check ${account.label} less often. We'll wait and try again.`, relayedRetryAfter(relayed.header ?? relayed.headers));
  if (status < 200 || status >= 300) return failure("provider_error", `${name}'s usage service answered ${account.label}'s check with an error (HTTP ${status}).`);
  let body: unknown = relayed.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      // Never quote it: it is the provider's own answer about the account.
      body = null;
    }
  }
  const observedAt = context.now();
  const parsed = account.family === "claude" ? parseClaudeUsage(body, observedAt) : account.family === "codex" ? parseCodexUsage(body, observedAt) : parseModelQuota(body, observedAt, account.family);
  if (parsed === null) return failure("unexpected_response", `${name} answered ${account.label}'s check without its limits, so no reading was stored.`);
  return { ok: true, items: parsed.items, idle: parsed.idle };
}

/** A model's quota bucket: models of one family draw on one allowance. First match wins. */
const MODEL_BUCKETS: ReadonlyArray<readonly [string, RegExp]> = [
  ["claude", /claude/],
  ["gemini-flash", /gemini.*flash/],
  ["gemini-pro", /gemini.*pro/],
  ["gemini", /gemini/],
];

/**
 * `fetchAvailableModels` as readings. The answer lists every model with its own
 * `quotaInfo: { remainingFraction, resetTime }`, and models of one family share an
 * allowance, so thirty rows would say the same four things. Each model goes to a bucket
 * (`claude`, `gemini-pro`, `gemini-flash`, `gemini`, `other`) and a bucket reads as its most
 * used member: at most five limits, keyed `<family>.<bucket>`.
 *
 * A quota with a reset time and no `remainingFraction` is an exhausted one (the field is
 * omitted at zero). A bucket with nothing used has no window running: like a Codex window
 * that has not started, its reset moves with every ask, so it is named in `idle` and stores
 * nothing. The window's length is not reported.
 */
export function parseModelQuota(body: unknown, observedAt: string, family: "antigravity" | "gemini"): { items: ParsedItem[]; idle: string[] } | null {
  const models = asRecord(asRecord(body)?.models);
  if (models === null) return null;
  const buckets = new Map<string, { used: number; reset: unknown }>();
  for (const [model, value] of Object.entries(models)) {
    const quota = asRecord(asRecord(value)?.quotaInfo);
    if (quota === null) continue;
    const fraction = quota.remainingFraction;
    const hasReset = quota.resetTime !== undefined && quota.resetTime !== null;
    if (fraction === undefined || fraction === null ? !hasReset : typeof fraction !== "number" || !Number.isFinite(fraction)) continue;
    const remaining = typeof fraction === "number" ? Math.min(1, Math.max(0, fraction)) : 0;
    const used = Math.round((1 - remaining) * 1000) / 10;
    const bucket = MODEL_BUCKETS.find(([, pattern]) => pattern.test(model.toLowerCase()))?.[0] ?? "other";
    const held = buckets.get(bucket);
    if (held === undefined || used > held.used) buckets.set(bucket, { used, reset: quota.resetTime });
  }
  const items: ParsedItem[] = [];
  const idle: string[] = [];
  for (const [bucket, { used, reset }] of [...buckets].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const limitKey = `${family}.${bucket}`;
    if (used === 0) {
      idle.push(limitKey);
      items.push(skip("not_reported_by_source", limitKey, observedAt));
      continue;
    }
    const resetsAt = normalizeInstant(reset);
    const reading: BudgetReading = {
      limitKey,
      unit: "percent_of_limit",
      usedPercent: used,
      resetsAt,
      resetsAtSource: resetsAt === null ? null : "observed_absolute",
      windowSeconds: null,
      windowSecondsSource: null,
      planTier: null,
      method: "observed",
      // An undocumented endpoint, as the Claude and Codex ones are.
      confidence: "medium",
      source: { kind: "usage_poll", harnessVersion: null, field: `fetchAvailableModels.${bucket}` },
      observedAt,
      // The answer carries no timestamp of its own: observedAt is this machine's clock when it arrived.
      observedAtSource: "capture",
      sessionRef: null,
      missing: {
        planTier: "not_reported_by_source",
        sessionRef: "not_reported_by_source",
        windowSeconds: "not_reported_by_source",
        ...(resetsAt === null ? { resetsAt: reset === undefined || reset === null ? "reset_not_reported" : "parse_error" } : {}),
      },
    };
    items.push({ kind: "reading", reading });
  }
  return { items, idle };
}

export interface ProxyTestResult {
  readonly ok: boolean;
  /** Null when the hub answered; else why it did not, in one sentence that holds no secret. */
  readonly error: string | null;
  readonly errorCode: PollFailure["code"] | null;
  /** The pooled sign-ins found, by provider. */
  readonly providers: ReadonlyArray<{ readonly provider: string; readonly name: string; readonly count: number; readonly supported: boolean }>;
  readonly accounts: ReadonlyArray<{ readonly accountRef: string; readonly label: string; readonly provider: string; readonly supported: boolean }>;
}

/** The pooled sign-ins counted by provider, in the order they are listed. */
export function providerCounts(accounts: ReadonlyArray<Pick<ProxyAccount, "provider">>): ProxyTestResult["providers"] {
  const counts = new Map<string, number>();
  for (const account of accounts) counts.set(account.provider, (counts.get(account.provider) ?? 0) + 1);
  return [...counts].map(([provider, count]) => {
    const family = proxyFamilyOf(provider);
    return { provider, name: family === null ? provider : PROXY_FAMILIES[family].name, count, supported: family !== null };
  });
}

/** Connect and list what the hub pools. Asks no provider and stores nothing. */
export async function testProxySource(source: HubSource, key: string, context: ProxyContext): Promise<ProxyTestResult> {
  const found = await discoverProxyAccounts(source, key, context);
  if (!found.ok) return { ok: false, error: found.message, errorCode: found.code, providers: [], accounts: [] };
  return {
    ok: true,
    error: null,
    errorCode: null,
    providers: providerCounts(found.accounts),
    accounts: found.accounts.map((account) => ({ accountRef: account.accountRef, label: account.label, provider: account.provider, supported: account.family !== null })),
  };
}
