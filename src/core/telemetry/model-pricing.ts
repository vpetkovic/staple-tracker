import { z } from "zod";
import type { TokenCounts } from "./usage-ledger.js";

/** Bump when changing rates, coverage or interpretation of the token buckets. */
export const MODEL_PRICING_CATALOG_VERSION = "2026-12-28.1";

type ServiceTier = "default" | "priority";
type Provider = "openai" | "anthropic" | "google";

export interface ModelPricingEntry {
  readonly provider: Provider;
  /** Exact canonical ID after normalization. Never match an entire model family by prefix. */
  readonly modelPattern: string;
  readonly currency: "USD";
  /** UTC dates, inclusive start and exclusive end. */
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
  readonly serviceTier: ServiceTier;
  readonly inputPerMillion: number;
  readonly cacheReadPerMillion: number;
  readonly cacheWritePerMillion: number | null;
  readonly outputPerMillion: number;
  readonly reasoningPerMillion?: number;
  readonly reasoningIncludedInOutput: boolean;
  readonly longContext?: { threshold: number; inputMultiplier: number; outputMultiplier: number };
}

export interface ModelPricingUsage extends Omit<TokenCounts, "totalTokens"> {
  model: string | null;
  observedAt: string;
  serviceTier?: ServiceTier | null;
  /** When available, distinguishes separate Gemini thoughts from inclusive host output. */
  totalTokens?: number | null;
}

type Rates = [input: number, cacheRead: number, cacheWrite: number | null, output: number];
type Options = Pick<ModelPricingEntry, "effectiveTo" | "longContext"> & { serviceTier?: ServiceTier };

function rate(provider: Provider, modelPattern: string, effectiveFrom: string,
  [inputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion]: Rates,
  options: Options = {}): ModelPricingEntry {
  return {
    provider, modelPattern, effectiveFrom, currency: "USD", serviceTier: "default", ...options,
    inputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion,
    // Responses reasoning and Claude thinking are subsets of output. Gemini's
    // native total_thought_tokens is separate (ai.google.dev/gemini-api/docs/thinking).
    reasoningIncludedInOutput: provider !== "google",
  };
}

const openaiLong = { threshold: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 };
const geminiProLong = { threshold: 200_000, inputMultiplier: 2, outputMultiplier: 1.5 };
const codexRetirement = { effectiveTo: "2026-07-23" };

function gpt6(id: string, from: string, [input, read, write, output]: [number, number, number, number]) {
  return [
    rate("openai", id, from, [input, read, write, output], { longContext: openaiLong }),
    rate("openai", id, from, [input * 2, read * 2, write * 2, output * 2],
      { longContext: openaiLong, serviceTier: "priority" }),
  ];
}

// Public text API estimates in USD per million [fresh, read, write, output].
// Use default retention where the ledger lacks a cache lifetime. No tool, storage,
// residency or subscription charges. Close old windows before adding new prices.
export const MODEL_PRICING_CATALOG: readonly ModelPricingEntry[] = [
  // https://developers.openai.com/api/docs/pricing and individual model pages.
  // Windows follow https://developers.openai.com/api/docs/changelog and /deprecations.
  // Automatic cache population costs ordinary input on older models. GPT-6
  // writes use 30-minute retention. "Fast" is the renamed priority service.
  rate("openai", "o1", "2024-12-17", [15, 7.5, 15, 60], { effectiveTo: "2026-10-23" }),
  rate("openai", "o3-mini", "2025-01-31", [1.1, 0.55, 1.1, 4.4], { effectiveTo: "2026-10-23" }),
  rate("openai", "o3", "2025-04-16", [10, 2.5, 10, 40], { effectiveTo: "2025-06-10" }),
  rate("openai", "o3", "2025-06-10", [2, 0.5, 2, 8], { effectiveTo: "2026-12-11" }),
  rate("openai", "o4-mini", "2025-04-16", [1.1, 0.275, 1.1, 4.4], { effectiveTo: "2026-10-23" }),
  rate("openai", "codex-mini-latest", "2025-05-16", [1.5, 0.375, 1.5, 6], { effectiveTo: "2026-02-12" }),
  rate("openai", "gpt-5", "2025-08-07", [1.25, 0.125, 1.25, 10], { effectiveTo: "2026-12-11" }),
  rate("openai", "gpt-5", "2025-08-07", [2.5, 0.25, 2.5, 20], { serviceTier: "priority", effectiveTo: "2026-12-11" }),
  rate("openai", "gpt-5-mini", "2025-08-07", [0.25, 0.025, 0.25, 2], { effectiveTo: "2026-12-11" }),
  rate("openai", "gpt-5-codex", "2025-09-23", [1.25, 0.125, 1.25, 10], codexRetirement),
  rate("openai", "gpt-5.1", "2025-11-13", [1.25, 0.125, 1.25, 10], { effectiveTo: "2027-04-01" }),
  rate("openai", "gpt-5.1-codex", "2025-11-13", [1.25, 0.125, 1.25, 10], codexRetirement),
  rate("openai", "gpt-5.1-codex-mini", "2025-11-13", [0.25, 0.025, 0.25, 2], codexRetirement),
  rate("openai", "gpt-5.1-codex-max", "2025-12-04", [1.25, 0.125, 1.25, 10], codexRetirement),
  rate("openai", "gpt-5.2", "2025-12-11", [1.75, 0.175, 1.75, 14]),
  rate("openai", "gpt-5.2-codex", "2026-01-14", [1.75, 0.175, 1.75, 14], codexRetirement),
  rate("openai", "gpt-5.3-codex", "2026-02-24", [1.75, 0.175, 1.75, 14], { effectiveTo: "2027-04-01" }),
  rate("openai", "gpt-5.4", "2026-03-05", [2.5, 0.25, 2.5, 15], { longContext: openaiLong }),
  rate("openai", "gpt-5.4-mini", "2026-03-17", [0.75, 0.075, 0.75, 4.5]),
  rate("openai", "gpt-5.5", "2026-04-24", [5, 0.5, 5, 30], { longContext: openaiLong }),
  ...gpt6("gpt-6-astra", "2026-09-03", [10, 1, 12.5, 50]),
  ...gpt6("gpt-6-sol", "2026-09-22", [2, 0.2, 2.5, 10]),
  ...gpt6("gpt-6-luna", "2026-09-22", [0.1, 0.01, 0.125, 0.5]),
  ...gpt6("gpt-6.1-sol", "2026-09-29", [2, 0.1, 2.5, 10]),
  ...gpt6("gpt-6.1-terra", "2026-10-26", [1, 0.05, 1.25, 5]),
  ...gpt6("gpt-6.2-astra", "2026-11-17", [8, 0.4, 10, 40]),
  ...gpt6("gpt-6.2-sol", "2026-11-17", [2, 0.1, 2.5, 10]),
  ...gpt6("gpt-6.3-astra", "2026-12-11", [8, 0.4, 10, 40]),

  // https://platform.claude.com/docs/en/about-claude/pricing (5-minute writes)
  // https://platform.claude.com/docs/en/release-notes/overview (Oct 7 read discount)
  rate("anthropic", "claude-sonnet-4", "2025-05-22", [3, 0.3, 3.75, 15], { effectiveTo: "2026-06-15" }),
  rate("anthropic", "claude-opus-4", "2025-05-22", [15, 1.5, 18.75, 75], { effectiveTo: "2026-06-15" }),
  rate("anthropic", "claude-opus-4-1", "2025-08-05", [15, 1.5, 18.75, 75], { effectiveTo: "2026-08-05" }),
  rate("anthropic", "claude-sonnet-4-5", "2025-09-29", [3, 0.3, 3.75, 15], { effectiveTo: "2026-11-30" }),
  rate("anthropic", "claude-haiku-4-5", "2025-10-15", [1, 0.1, 1.25, 5]),
  rate("anthropic", "claude-opus-4-5", "2025-11-24", [5, 0.5, 6.25, 25]),
  rate("anthropic", "claude-opus-4-6", "2026-02-05", [5, 0.5, 6.25, 25]),
  rate("anthropic", "claude-sonnet-4-6", "2026-02-17", [3, 0.3, 3.75, 15]),
  rate("anthropic", "claude-opus-4-7", "2026-04-16", [5, 0.5, 6.25, 25]),
  rate("anthropic", "claude-opus-4-8", "2026-05-28", [5, 0.5, 6.25, 25]),
  rate("anthropic", "claude-sonnet-5", "2026-06-30", [2, 0.2, 2.5, 10]),
  rate("anthropic", "claude-opus-5", "2026-07-24", [5, 0.5, 6.25, 25]),
  rate("anthropic", "claude-opus-5-5", "2026-09-22", [4, 0.2, 5, 20]),
  rate("anthropic", "claude-sonnet-5-5", "2026-09-28", [2, 0.2, 2.5, 10], { effectiveTo: "2026-10-07" }),
  rate("anthropic", "claude-sonnet-5-5", "2026-10-07", [2, 0.1, 2.5, 10]),
  rate("anthropic", "claude-opus-5-6", "2026-12-21", [4, 0.2, 5, 20]),
  rate("anthropic", "claude-sonnet-5-6", "2026-12-21", [2, 0.1, 2.5, 10]),

  // https://ai.google.dev/gemini-api/docs/pricing and /changelog
  // No per-token write estimate for storage billed by time or implicit-only caching.
  rate("google", "gemini-2.5-flash-lite", "2025-07-22", [0.1, 0.01, null, 0.4]),
  rate("google", "gemini-2.5-flash", "2025-06-17", [0.3, 0.03, null, 2.5]),
  rate("google", "gemini-2.5-pro", "2025-06-17", [1.25, 0.125, null, 10],
    { effectiveTo: "2026-12-01", longContext: geminiProLong }),
  // From December 1 Google routes 2.5 Pro to 3.8 Flash at the latter's rates.
  rate("google", "gemini-2.5-pro", "2026-12-01", [0.75, 0.075, null, 3.75], { effectiveTo: "2027-01-01" }),
  rate("google", "gemini-3-pro-preview", "2025-11-18", [2, 0.2, null, 12], { longContext: geminiProLong }),
  rate("google", "gemini-3-flash-preview", "2025-12-17", [0.5, 0.05, null, 3]),
  rate("google", "gemini-3.1-pro-preview", "2026-02-19", [2, 0.2, null, 12], { longContext: geminiProLong }),
  rate("google", "gemini-3.8-flash", "2026-09-02", [0.75, 0.075, null, 3.75], { effectiveTo: "2027-01-01" }),
  rate("google", "gemini-4-neon", "2026-11-18", [3, 0.15, null, 15], { effectiveTo: "2027-01-12" }),
];

const aliases = new Map([
  ["codex-mini", "codex-mini-latest"],
  ["claude-opus-4-5-thinking", "claude-opus-4-5"],
  ["gemini-3-pro", "gemini-3-pro-preview"],
  ["gemini-3-pro-high", "gemini-3-pro-preview"],
  ["gemini-3-pro-low", "gemini-3-pro-preview"],
  ["gemini-3-flash", "gemini-3-flash-preview"],
  ["gemini-3.1-pro", "gemini-3.1-pro-preview"],
]);

const observedDate = z.string().datetime({ offset: true }).or(z.string().date());

function lookup(model: string, observedAt: string, tier: ServiceTier): ModelPricingEntry | undefined {
  if (!observedDate.safeParse(observedAt).success) return;
  const timestamp = Date.parse(observedAt);
  if (!Number.isFinite(timestamp)) return;
  const day = new Date(timestamp).toISOString().slice(0, 10);
  const name = model.trim().toLowerCase();
  const prefix = /^(openai|anthropic|google|models)[/:]/.exec(name);
  const provider = prefix?.[1] === "models" ? "google" : prefix?.[1];
  const id = name.slice(prefix?.[0].length ?? 0).replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, "")
    .replace(/^(?:claude-)?(opus|sonnet|haiku)-(\d+)\.(\d+)$/, "claude-$1-$2-$3");
  const canonical = aliases.get(id) ?? id;
  return MODEL_PRICING_CATALOG.find(entry =>
    (!provider || entry.provider === provider) && entry.modelPattern === canonical && entry.serviceTier === tier &&
    entry.effectiveFrom <= day && (!entry.effectiveTo || day < entry.effectiveTo));
}

/** Price one normalized usage_requests row. A missing estimate must stay unpriced. */
export function priceUsageTokens(usage: ModelPricingUsage) {
  const { model, observedAt, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens } = usage;
  if (!model || inputTokens == null || outputTokens == null) return null;
  const counts = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens];
  if (counts.some(n => n != null && (!Number.isSafeInteger(n) || n < 0))) return null;
  const entry = lookup(model, observedAt, usage.serviceTier ?? "default");
  if (!entry || (cacheWriteTokens && entry.cacheWritePerMillion === null)) return null;

  // Codex and ACP already subtract reads and writes. Claude reports fresh input directly.
  const reads = cacheReadTokens ?? 0;
  const writes = cacheWriteTokens ?? 0;
  const prompt = inputTokens + reads + writes;
  const long = entry.longContext && prompt > entry.longContext.threshold ? entry.longContext : undefined;
  const inputCost = inputTokens * entry.inputPerMillion + reads * entry.cacheReadPerMillion +
    writes * (entry.cacheWritePerMillion ?? 0);

  // A host may have folded Gemini thoughts into output. An exact ledger
  // total proves inclusion. Otherwise require the separate native count.
  const baseTokens = prompt + outputTokens;
  const separate = entry.reasoningIncludedInOutput || totalTokens === baseTokens ? 0 : reasoningTokens;
  if (separate == null || (separate === 0 && (reasoningTokens ?? 0) > outputTokens) || (totalTokens != null && totalTokens !== baseTokens + separate)) return null;
  const outputCost = outputTokens * entry.outputPerMillion +
    separate * (entry.reasoningPerMillion ?? entry.outputPerMillion);
  const amount = (inputCost * (long?.inputMultiplier ?? 1) + outputCost * (long?.outputMultiplier ?? 1)) / 1_000_000;
  return {
    amount, currency: entry.currency, catalogVersion: MODEL_PRICING_CATALOG_VERSION,
    matchedModel: entry.modelPattern, effectiveFrom: entry.effectiveFrom, serviceTier: entry.serviceTier,
  };
}
