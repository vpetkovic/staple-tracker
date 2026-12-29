import { describe, expect, it } from "vitest";
import { MODEL_PRICING_CATALOG, MODEL_PRICING_CATALOG_VERSION, priceUsageTokens } from "../src/core/telemetry/model-pricing.js";

const usage = {
  model: "gpt-5", observedAt: "2026-02-01T12:00:00Z",
  inputTokens: 4, cacheReadTokens: 8, cacheWriteTokens: null, outputTokens: 5, reasoningTokens: 3,
};

describe("priceUsageTokens", () => {
  it("prices the Codex ledger split of 12 raw input tokens and 5 output tokens exactly once", () => {
    expect(priceUsageTokens(usage)).toEqual({
      amount: (4 * 1.25 + 8 * 0.125 + 5 * 10) / 1_000_000,
      currency: "USD", catalogVersion: MODEL_PRICING_CATALOG_VERSION, matchedModel: "gpt-5",
      effectiveFrom: "2025-08-07", serviceTier: "default",
    });
  });

  it("prices Claude's fresh, read, creation and output buckets without adding extended thinking", () => {
    const price = priceUsageTokens({ ...usage, model: "anthropic/claude-sonnet-4-20250514", cacheWriteTokens: 6 });
    expect(price?.amount).toBeCloseTo((4 * 3 + 8 * 0.3 + 6 * 3.75 + 5 * 15) / 1_000_000, 12);
  });

  it("prices GPT-6 cache writes and includes reasoning at both processing speeds", () => {
    const row = { ...usage, model: "gpt-6.1-sol", observedAt: "2026-10-01", cacheWriteTokens: 2 };
    const standard = (4 * 2 + 8 * 0.1 + 2 * 2.5 + 5 * 10) / 1_000_000;
    expect(priceUsageTokens({ ...row, serviceTier: null })?.amount).toBeCloseTo(standard, 12);
    expect(priceUsageTokens({ ...row, serviceTier: "priority" })).toMatchObject({
      serviceTier: "priority", amount: expect.closeTo(standard * 2, 12),
    });
  });

  it("does not substitute default rates when priority pricing is unknown", () => {
    expect(priceUsageTokens({ ...usage, model: "claude-opus-4-5", serviceTier: "priority" })).toBeNull();
  });

  it("uses the entire prompt, including cache, at the long-context threshold", () => {
    const row = { ...usage, model: "gpt-6.3-astra", observedAt: "2026-12-12", cacheReadTokens: 271_996 };
    expect(priceUsageTokens(row)?.amount).toBeCloseTo((4 * 8 + 271_996 * 0.4 + 5 * 40) / 1_000_000, 12);
    expect(priceUsageTokens({ ...row, inputTokens: 5 })?.amount)
      .toBeCloseTo((5 * 16 + 271_996 * 0.8 + 5 * 60) / 1_000_000, 12);
  });

  it("bills separate Gemini thoughts once and respects ledger totals that already include them", () => {
    const row = { ...usage, model: "google/gemini-4-neon", observedAt: "2026-12-01" };
    const separate = (4 * 3 + 8 * 0.15 + (5 + 3) * 15) / 1_000_000;
    expect(priceUsageTokens(row)?.amount).toBeCloseTo(separate, 12);
    expect(priceUsageTokens({ ...row, totalTokens: 20 })?.amount).toBeCloseTo(separate, 12);
    expect(priceUsageTokens({ ...row, totalTokens: 17 })?.amount)
      .toBeCloseTo((4 * 3 + 8 * 0.15 + 5 * 15) / 1_000_000, 12);
    expect(priceUsageTokens({ ...row, totalTokens: 19 })).toBeNull();
    expect(priceUsageTokens({ ...row, cacheWriteTokens: 1 })).toBeNull();
  });

  it("leaves missing or contradictory billable counts unpriced", () => {
    const row = { ...usage, model: "gemini-3-flash", reasoningTokens: null };
    expect(priceUsageTokens(row)).toBeNull();
    expect(priceUsageTokens({ ...row, totalTokens: 17 })?.amount).toBeCloseTo((4 * 0.5 + 8 * 0.05 + 5 * 3) / 1_000_000, 12);
    expect(priceUsageTokens({ ...usage, totalTokens: 18 })).toBeNull();
  });

  it("uses half-open UTC days at launch, price drop and retirement", () => {
    const price = (observedAt: string) => priceUsageTokens({ ...usage, model: "o3", observedAt });
    expect(price("2025-04-15T23:59:59Z")).toBeNull();
    expect(price("2025-04-16")?.amount).toBe((4 * 10 + 8 * 2.5 + 5 * 40) / 1_000_000);
    expect(price("2025-06-10T00:30:00+01:00")?.effectiveFrom).toBe("2025-04-16");
    expect(price("2025-06-10T00:00:00Z")).toMatchObject({
      effectiveFrom: "2025-06-10", amount: (4 * 2 + 8 * 0.5 + 5 * 8) / 1_000_000,
    });
    expect(price("2025-07-01")?.effectiveFrom).toBe("2025-06-10");
    expect(price("2026-12-11")).toBeNull();
  });

  it("applies the Sonnet 5.5 cache-read discount from October 7", () => {
    const row = { ...usage, model: "claude-sonnet-5-5", inputTokens: 0, cacheReadTokens: 100_000,
      outputTokens: 0, reasoningTokens: null };
    expect(priceUsageTokens({ ...row, observedAt: "2026-10-06" })?.amount).toBe(0.02);
    expect(priceUsageTokens({ ...row, observedAt: "2026-10-07" })?.amount).toBe(0.01);
  });

  it.each([
    [" OPENAI/GPT-5-mini-2025-08-07 ", "gpt-5-mini"],
    ["openai:gpt-5", "gpt-5"],
    ["openai/gpt-5.2-codex", "gpt-5.2-codex"],
    ["codex-mini", "codex-mini-latest"],
    ["ANTHROPIC/claude-opus-4-1-20250805", "claude-opus-4-1"],
    ["claude-opus-4-5-thinking", "claude-opus-4-5"],
    ["google/gemini-3-pro-high", "gemini-3-pro-preview"],
    ["models/gemini-2.5-flash-lite", "gemini-2.5-flash-lite"],
  ])("recognizes %s", (model, matchedModel) => {
    expect(priceUsageTokens({ ...usage, model })?.matchedModel).toBe(matchedModel);
  });

  it("recognizes the dotted Claude alias and canonicalizes the result", () => {
    expect(priceUsageTokens({ ...usage, model: "anthropic/opus-5.6", observedAt: "2026-12-24" }))
      .toMatchObject({ matchedModel: "claude-opus-5-6", amount: (4 * 4 + 8 * 0.2 + 5 * 20) / 1_000_000 });
  });

  it.each([null, "", "custom/gpt-5", "anthropic/gpt-5", "gpt-5-custom", "gemini-3", "claude-unknown"])(
    "leaves unrecognized model %s unpriced", model => {
      expect(priceUsageTokens({ ...usage, model })).toBeNull();
    },
  );

  it.each(["", "2026-02-30", "2026-02-01T12:00:00", "2026-02-01garbage"])("rejects ambiguous date %s", observedAt => {
    expect(priceUsageTokens({ ...usage, observedAt })).toBeNull();
  });

  it("rejects included reasoning counts that exceed output tokens", () => {
    expect(priceUsageTokens({ ...usage, model: "gpt-5", outputTokens: 5, reasoningTokens: 10 })).toBeNull();
    expect(priceUsageTokens({ ...usage, model: "google/gemini-3-pro-high", outputTokens: 5, reasoningTokens: 10, totalTokens: 17 })).toBeNull();
  });

  it("distinguishes explicit zero from absent input or output", () => {
    const zero = { ...usage, inputTokens: 0, outputTokens: 0, cacheReadTokens: null, reasoningTokens: null };
    expect(priceUsageTokens(zero)?.amount).toBe(0);
    expect(priceUsageTokens({ ...zero, inputTokens: null, outputTokens: null })).toBeNull();
    expect(priceUsageTokens({ ...usage, inputTokens: null })).toBeNull();
    expect(priceUsageTokens({ ...usage, outputTokens: null })).toBeNull();
  });

  it.each([
    { inputTokens: -1 }, { cacheReadTokens: -1 }, { cacheWriteTokens: -1 }, { outputTokens: -1 },
    { reasoningTokens: -1 }, { inputTokens: 0.5 }, { cacheReadTokens: NaN }, { outputTokens: Infinity },
    { outputTokens: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid counts %o even in included buckets", invalid => {
    expect(priceUsageTokens({ ...usage, ...invalid })).toBeNull();
  });
});

it("keeps every model and tier unambiguous on the first day of each pricing window", () => {
  for (const entry of MODEL_PRICING_CATALOG) {
    const { modelPattern, serviceTier, effectiveFrom } = entry;
    const windows = MODEL_PRICING_CATALOG.filter(other => other.modelPattern === modelPattern &&
      other.serviceTier === serviceTier && other.effectiveFrom <= effectiveFrom &&
      (!other.effectiveTo || other.effectiveTo > effectiveFrom));
    expect(windows, modelPattern).toEqual([entry]);
    const price = priceUsageTokens({ ...usage, model: modelPattern, serviceTier, observedAt: effectiveFrom });
    expect(price, modelPattern).toMatchObject({ matchedModel: modelPattern, effectiveFrom, serviceTier });
  }
});
