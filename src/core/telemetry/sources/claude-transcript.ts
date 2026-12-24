import { basename, sep } from "node:path";
import { readJsonl } from "../collection/file-cursor.js";
import { normalizeInstant, sessionRefOf } from "../formats.js";
import { requestKeyOf, tokenCount, usageModel, type SessionCostUpdate, type UsageRequest } from "../usage-ledger.js";

const harness = "claude_code";

/** Project only usage metadata. The parent cost-state already includes subagent spend. */
export function scanClaudeTranscript(path: string, offset: number, modifiedAt: string) {
  const { text, completeBytes } = readJsonl(path, offset, true);
  const parts = path.split(sep);
  const subagent = parts.lastIndexOf("subagents");
  const fallback = subagent > 0 ? parts[subagent - 1]! : basename(path, ".jsonl");
  const requests: UsageRequest[] = [];
  const sessionCosts: SessionCostUpdate[] = [];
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
      if (subagent >= 0) continue;
      const state = row.costState ?? row;
      const amount = state.totalCostUSD;
      const snapshot = { ...common, observedAt: observedAt ?? modifiedAt, currency: "USD" as const };
      if (state.hasUnknownModelCost === true || row.hasUnknownModelCost === true) {
        sessionCosts.push({ ...snapshot, costAmount: null });
      } else if (Number.isFinite(amount) && amount >= 0) {
        sessionCosts.push({ ...snapshot, costAmount: amount, costProvenance: "api_equivalent" });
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
    requests.push({
      ...common, observedAt, requestKey: requestKeyOf(harness, sessionRef, message.id),
      model: usageModel(message.model), inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens: null,
      totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0),
    });
  }
  return { requests, sessionCosts, completeBytes };
}
