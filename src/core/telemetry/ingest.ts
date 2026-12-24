/**
 * The one ingestion method (design/execution-telemetry.md, "Surfaces"): `staple budget
 * ingest` and the MCP tool `record_budget_sample` both call {@link ingestBudget}, so the
 * two cannot answer differently.
 *
 * Order matters for privacy and for consent:
 *
 *   1. Budget capture must be on for a harness source (it is off by default). Nothing
 *      is read from a harness until the operator enables it.
 *   2. The account is resolved from `--account` or a machine binding BEFORE the input
 *      is parsed or a rollout is opened. With neither, the refusal names the missing
 *      binding and nothing was read or stored.
 *   3. The source parser reads only its rate-limit fields.
 *   4. Each reading goes through {@link BudgetStore.record}.
 *
 * Local only: stdin, local files and `hub.db`. No network call is made or triggered;
 * live polling (`polling/`) makes its request first and hands the readings to
 * {@link ingestPolledReadings}, which stores them through the same tail, as a CLIProxyAPI
 * hub's poll does through {@link ingestProxyReadings}.
 */
import { join } from "node:path";
import { Hub } from "../hub.js";
import { StapleError } from "../types.js";
import { readConfig } from "../../config/file.js";
import { BudgetStore, type AttemptLink, type SampleOutcome } from "./budget-store.js";
import {
  claudeBindingFor,
  claudeConfigDir,
  codexBindingFor,
  expandHomePath,
  invalidClaudeBindingFor,
  invalidCodexBindingFor,
  resolveAccount,
  type AccountSource,
} from "./bindings.js";
import { livePollingOn, proxySourcesOf, type KnownBinding } from "./config.js";
import { assertAccountRef, assertProvider, type BudgetSourceKind } from "./formats.js";
import { parseClaudeStatusline } from "./sources/claude-statusline.js";
import { scanCodexRollout, type RolloutScan, type SessionMeta } from "./sources/codex-rollout.js";
import { parseManualReading, parseProviderReading } from "./sources/manual.js";
import type { ParsedItem } from "./sources/types.js";

/** The source tokens every surface spells the same way. */
export const INGEST_SOURCES = ["claude-statusline", "codex-rollout", "manual", "provider"] as const;
export type IngestSource = (typeof INGEST_SOURCES)[number];

export interface IngestRequest {
  readonly source: IngestSource;
  /** claude-statusline: the status-line JSON exactly as Claude Code sent it. */
  readonly input?: string;
  /** claude-statusline: the config directory to bind by. Defaults to `CLAUDE_CONFIG_DIR`, then `~/.claude`. */
  readonly configDir?: string;
  /** codex-rollout: one rollout-*.jsonl file. */
  readonly file?: string;
  /**
   * codex-rollout, the collector only: read the lines after `offset` with a previous
   * scan's metadata (`budget collect`, for a grown file whose copy run already ended).
   * Not exposed on the CLI or MCP.
   */
  readonly rolloutFrom?: { readonly offset: number; readonly meta: SessionMeta | null };
  readonly account?: string;
  readonly provider?: string;
  readonly harness?: string;
  readonly harnessSession?: string;
  readonly observedAt?: string;
  readonly windowSeconds?: number;
  /** manual or provider: the provider's name for the limit. */
  readonly limitKey?: string;
  /** manual or provider: percent used, 0-100 (above 100 is kept). */
  readonly used?: number | string;
  /** Both accept an instant. Only manual accepts a duration the screen showed. */
  readonly resetsAt?: string;
}

export interface IngestResult {
  readonly source: BudgetSourceKind;
  readonly provider: string;
  readonly accountRef: string;
  readonly accountSource: AccountSource;
  /** One per reading or skipped line, in input order. */
  readonly outcomes: SampleOutcome[];
  readonly storedCount: number;
  /** Skipped readings by reason: `unchanged`, `forgotten`, `fork_copied`, `not_reported_by_source`, `parse_error`. */
  readonly skipped: Record<string, number>;
}

/** Links a reading to an attempt. Attempts supply this; with none, nothing matches. */
/**
 * The attempt a reading belongs to (`attempt-link.ts`). `observedAt` is when the reading was
 * true, so a backfilled reading never links to an attempt that started after it.
 */
export type AttemptLinker = (reading: { provider: string; accountRef: string; sessionRef: string | null; observedAt?: string }) => AttemptLink;

export interface IngestDeps {
  /** The staple home: its `config.json` and its `hub.db`. */
  readonly home: string;
  readonly now?: () => string;
  readonly env?: NodeJS.ProcessEnv;
  readonly attemptLinker?: AttemptLinker;
  /**
   * True only when the operator typed the command (the CLI). A manual reading is the
   * operator's own word, so the CLI accepts it with capture off; an agent calling the
   * MCP tool is not the operator, and is held to the opt-in like any harness source.
   */
  readonly operator?: boolean;
  /** Told what a codex-rollout scan found beyond its readings, so the collector can resume after it. */
  readonly onRolloutScan?: (scan: Omit<RolloutScan, "items">) => void;
}

const SOURCE_KIND: Readonly<Record<IngestSource, BudgetSourceKind>> = {
  "claude-statusline": "claude_code_statusline",
  "codex-rollout": "codex_rollout",
  manual: "operator_manual",
  provider: "provider_report",
};

const noAttempt: AttemptLinker = () => ({ reason: "no_matching_attempt" });

function requireField<T>(value: T | undefined, message: string): T {
  if (value === undefined || (typeof value === "string" && value.trim() === "")) throw new StapleError("validation", message);
  return value;
}

export function ingestBudget(request: IngestRequest, deps: IngestDeps): IngestResult {
  if (!(INGEST_SOURCES as readonly string[]).includes(request.source)) {
    throw new StapleError("validation", `Unknown budget source "${String(request.source)}". Use one of: ${INGEST_SOURCES.join(", ")}.`);
  }
  const now = deps.now ?? (() => new Date().toISOString());
  const env = deps.env ?? process.env;
  const telemetry = readConfig(deps.home).config.telemetry;
  const kind = SOURCE_KIND[request.source];

  const operatorManual = request.source === "manual" && deps.operator === true;
  if (!operatorManual && !telemetry.budgetCapture) {
    throw new StapleError(
      "validation",
      request.source === "manual"
        ? "Budget capture is off on this machine, so an agent cannot record readings. It is opt-in: the operator enables it with `staple budget capture on`, or types a reading with `staple budget ingest --source manual`."
        : "Budget capture is off on this machine, so nothing was read from the harness. It is opt-in: `staple budget capture on` enables it.",
      { reason: "capture_disabled", source: kind },
    );
  }

  const capturedAt = now();
  let account: ReturnType<typeof resolveAccount>;
  let items: ParsedItem[];
  switch (request.source) {
    case "claude-statusline": {
      const configDir = request.configDir !== undefined ? expandHomePath(request.configDir) : claudeConfigDir(env);
      account = resolveAccount({
        source: "claude_code_statusline",
        binding: claudeBindingFor(telemetry, configDir),
        account: request.account,
        provider: request.provider,
        lookedUp: configDir,
        invalidBinding: invalidClaudeBindingFor(telemetry, configDir),
      });
      items = parseClaudeStatusline(requireField(request.input, "The status-line input is empty. Pipe Claude Code's status-line JSON to stdin."), capturedAt);
      break;
    }
    case "codex-rollout": {
      const file = expandHomePath(requireField(request.file, "Name the rollout file: staple budget ingest --source codex-rollout <file>."));
      const binding = codexBindingFor(telemetry, file);
      account = resolveAccount({
        source: "codex_rollout",
        binding,
        account: request.account,
        provider: request.provider,
        lookedUp: file,
        invalidBinding: invalidCodexBindingFor(telemetry, file),
      });
      // Ancestors are read only from the bound Codex home's sessions tree.
      const sessionsRoot = binding !== null && binding.source === "codex_rollout" ? join(expandHomePath(binding.home), "sessions") : undefined;
      const scan = scanCodexRollout(file, { sessionsRoot, from: request.rolloutFrom ?? null });
      items = scan.items;
      deps.onRolloutScan?.({ meta: scan.meta, completeBytes: scan.completeBytes, leadingRunEnded: scan.leadingRunEnded });
      break;
    }
    case "provider":
    case "manual": {
      const accountRef = requireField(request.account, "A reading needs --account: the label of the account the screen showed.");
      if (request.source === "provider") requireField(request.provider, "A provider reading needs --provider.");
      const matching = telemetry.bindings.find(
        (binding) => (binding as { accountRef?: unknown }).accountRef === accountRef && typeof (binding as { provider?: unknown }).provider === "string",
      ) as { provider: string } | undefined;
      const provider = request.source === "provider" ? request.provider : request.provider ?? matching?.provider;
      if (provider === undefined) {
        throw new StapleError(
          "validation",
          `No provider for account "${accountRef}": pass --provider (anthropic, openai, …), or bind the account to a source first.`,
        );
      }
      account = {
        provider: assertProvider(provider, "--provider"),
        accountRef: assertAccountRef(accountRef, "--account"),
        accountSource: "flag",
      };
      const input = {
        provider: account.provider,
        limitKey: requireField(request.limitKey, "A reading needs --limit-key: the provider's name for the limit (five_hour, seven_day, codex.primary)."),
        used: requireField(request.used, "A reading needs --used: the percentage used, as the screen shows it."),
        resetsAt: request.resetsAt,
      };
      items = request.source === "manual" ? parseManualReading(input, capturedAt) : parseProviderReading({
        ...input, harness: request.harness, harnessSession: request.harnessSession,
        observedAt: request.observedAt, windowSeconds: request.windowSeconds,
      }, capturedAt);
      break;
    }
  }

  return storeItems(kind, account, items, deps, now);
}

/** Offer each parsed item to the store, in order: the one tail every ingestion shares. */
function storeItems(
  kind: BudgetSourceKind,
  account: ReturnType<typeof resolveAccount>,
  items: readonly ParsedItem[],
  deps: IngestDeps,
  now: () => string,
): IngestResult {
  const link = deps.attemptLinker ?? noAttempt;
  const hub = Hub.openAt(deps.home);
  try {
    const store = new BudgetStore(hub.db);
    const outcomes = items.map((item): SampleOutcome => {
      if (item.kind === "skip") return { stored: false, reason: item.reason, limitKey: item.limitKey, observedAt: item.observedAt };
      return store.record({
        reading: item.reading,
        provider: account.provider,
        accountRef: account.accountRef,
        recordedAt: now(),
        attempt: link({ provider: account.provider, accountRef: account.accountRef, sessionRef: item.reading.sessionRef, observedAt: item.reading.observedAt }),
      });
    });
    const skipped: Record<string, number> = {};
    for (const outcome of outcomes) if (!outcome.stored) skipped[outcome.reason] = (skipped[outcome.reason] ?? 0) + 1;
    return {
      source: kind,
      provider: account.provider,
      accountRef: account.accountRef,
      accountSource: account.accountSource,
      outcomes,
      storedCount: outcomes.filter((outcome) => outcome.stored).length,
      skipped,
    };
  } finally {
    hub.close();
  }
}

/**
 * Store what a live poll read (`polling/run.ts`), through the same store tail every other
 * source goes through. Not an {@link IngestSource}: nothing typed at the CLI or sent by an
 * agent can claim to be a poll. The account is the binding's, the one the poll was made
 * for, and capture and live polling must both still be on when the answer arrives (either
 * may have been turned off while the request was in flight).
 */
export function ingestPolledReadings(request: { readonly binding: KnownBinding; readonly items: readonly ParsedItem[] }, deps: IngestDeps): IngestResult {
  const now = deps.now ?? (() => new Date().toISOString());
  const telemetry = readConfig(deps.home).config.telemetry;
  if (!telemetry.budgetCapture || !livePollingOn(telemetry)) {
    throw new StapleError("validation", "Budget capture or live polling was turned off while the provider was being asked, so nothing was stored.", {
      reason: telemetry.budgetCapture ? "live_polling_disabled" : "capture_disabled",
      source: "usage_poll",
    });
  }
  const { binding } = request;
  const stillBound = telemetry.bindings.some((candidate) => JSON.stringify(candidate) === JSON.stringify(binding));
  if (!stillBound) {
    throw new StapleError("validation", "The binding this poll was made for changed while the provider was being asked, so nothing was stored.", {
      reason: "no_binding_configured",
      source: "usage_poll",
    });
  }
  const account = { provider: assertProvider(binding.provider, "provider"), accountRef: binding.accountRef, accountSource: "machine_binding" as const };
  return storeItems("usage_poll", account, request.items, deps, now);
}

/**
 * Store what a CLIProxyAPI hub's poll read for one pooled account (`polling/cliproxy-run.ts`),
 * through the same store tail. Like {@link ingestPolledReadings} it is not an
 * {@link IngestSource}. The account is the one the poll made from the hub's list, and the
 * hub must still be saved and enabled when the answer arrives. A hub with a management key
 * is its own consent to ask that hub, so live polling need not be on; capture must be,
 * unless the operator pressed Refresh (`manual`).
 */
export function ingestProxyReadings(
  request: { readonly sourceId: string; readonly provider: string; readonly accountRef: string; readonly items: readonly ParsedItem[]; readonly manual?: boolean },
  deps: IngestDeps,
): IngestResult {
  const now = deps.now ?? (() => new Date().toISOString());
  const telemetry = readConfig(deps.home).config.telemetry;
  if (!telemetry.budgetCapture && request.manual !== true) {
    throw new StapleError("validation", "Budget capture was turned off while the hub was being asked, so nothing was stored.", { reason: "capture_disabled", source: "usage_poll" });
  }
  if (!proxySourcesOf(telemetry).some((source) => source.id === request.sourceId && source.enabled)) {
    throw new StapleError("validation", "The hub this poll was made for was removed or turned off while it was being asked, so nothing was stored.", {
      reason: "no_binding_configured",
      source: "usage_poll",
    });
  }
  const account = { provider: assertProvider(request.provider, "provider"), accountRef: assertAccountRef(request.accountRef, "accountRef"), accountSource: "machine_binding" as const };
  return storeItems("usage_poll", account, request.items, deps, now);
}
