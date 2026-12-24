import { basename, sep } from "node:path";
import { readJsonl } from "../collection/file-cursor.js";
import { normalizeInstant, sessionRefOf } from "../formats.js";
import { requestKeyOf, tokenCount, usageModel, type UsageLedger } from "../usage-ledger.js";

const harness = "claude_code";

/** Project only usage metadata. The parent cost-state already includes subagent spend. */
export function scanClaudeTranscript(path: string, offset: number, modifiedAt: string): UsageLedger & { completeBytes: number } {
  const { text, completeBytes } = readJsonl(path, offset, true);
  const parts = path.split(sep);
  const subagent = parts.lastIndexOf("subagents");
  const fallback = subagent > 0 ? parts[subagent - 1]! : basename(path, ".jsonl");
  const result: UsageLedger = { requests: [], sessionCosts: [] };
  for (const line of text.split("\n")) {
    if (!line.includes('"assistant"') && !line.includes('"cost-state"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.type !== "assistant" && row?.type !== "cost-state") continue;
    const sessionId = typeof row.sessionId === "string" && row.sessionId ? row.sessionId : fallback;
    const sessionRef = sessionRefOf(harness, sessionId);
    const common = { harness, sessionRef, source: "claude_transcript" as const };
    const observedAt = normalizeInstant(row.timestamp);
    if (row.type === "cost-state") {
      const state = row.costState ?? row;
      const amount = state.totalCostUSD;
      if (subagent < 0 && !state.hasUnknownModelCost && !row.hasUnknownModelCost && Number.isFinite(amount) && amount >= 0) {
        result.sessionCosts.push({ ...common, observedAt: observedAt ?? modifiedAt, currency: "USD",
          costAmount: amount, costProvenance: "api_equivalent" });
      }
      continue;
    }
    const message = row.message;
    const usage = message?.usage;
    if (!observedAt || typeof message?.id !== "string" || !message.id || !usage) continue;
    const inputTokens = tokenCount(usage.input_tokens);
    const outputTokens = tokenCount(usage.output_tokens);
    const cacheReadTokens = tokenCount(usage.cache_read_input_tokens);
    const cacheWriteTokens = tokenCount(usage.cache_creation_input_tokens);
    if (inputTokens === null && outputTokens === null) continue;
    result.requests.push({
      ...common, observedAt, requestKey: requestKeyOf(harness, sessionRef, message.id),
      model: usageModel(message.model), inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens: null,
      totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0),
    });
  }
  return { ...result, completeBytes };
}
