import { z } from "zod";
import { readConfig } from "../../../config/file.js";
import { StapleError } from "../../types.js";
import { ACCOUNT_REF_PATTERN, HARNESS_PATTERN, PROVIDER_PATTERN, sessionRefOf } from "../formats.js";
import { costProvenances, recordUsageRequests, requestKeyOf, usageModel } from "../usage-ledger.js";

const count = z.number().int().safe().nonnegative().optional();
const id = z.string().trim().min(1).max(512);
const event = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  providerId: z.string().regex(PROVIDER_PATTERN).optional(),
  accountId: z.string().regex(ACCOUNT_REF_PATTERN).optional(),
  workspaceSlug: z.string().regex(HARNESS_PATTERN).optional(),
  harness: z.string().regex(HARNESS_PATTERN),
  sessionId: id,
  requestId: id,
  observedAt: z.string().datetime({ offset: true }),
  model: z.string().refine(value => usageModel(value) !== null).optional(),
  inputTokens: count, cacheReadTokens: count, cacheWriteTokens: count, outputTokens: count,
  reasoningTokens: count, totalTokens: count,
  costAmount: z.number().nonnegative().finite().optional(),
  costCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
  costProvenance: z.enum(costProvenances).optional(),
}).strict().refine(row => {
  if (row.schemaVersion === 1 && (row.providerId || row.accountId || row.workspaceSlug)) return false;
  const price = [row.costAmount, row.costCurrency, row.costProvenance].filter(v => v !== undefined).length;
  const hasCounts = row.totalTokens !== undefined || row.inputTokens !== undefined || row.outputTokens !== undefined;
  return price === 3 || (price === 0 && hasCounts);
});

/** One versioned request per invocation. Errors never echo host data. */
export function ingestHostUsage(home: string, stdin: () => string) {
  if (!readConfig(home).config.telemetry.budgetCapture) throw new StapleError("validation", "Enable budget capture before sending host usage.");
  let value: unknown;
  try { value = JSON.parse(stdin()); } catch { throw new StapleError("validation", "Expected host usage JSON on stdin."); }
  const row = event.safeParse(value).data;
  if (!row) throw new StapleError("validation", "Expected schemaVersion 1 or 2 host usage with harness, sessionId, requestId, observedAt and token counts or a complete cost with provenance.");
  const { harness, requestId, sessionId, observedAt } = row;
  const sessionRef = sessionRefOf(harness, sessionId);
  if (!recordUsageRequests(home, [{
    harness, sessionRef, requestKey: requestKeyOf(harness, sessionRef, requestId), source: "host",
    providerId: row.providerId, accountId: row.accountId, workspaceSlug: row.workspaceSlug,
    observedAt: new Date(observedAt).toISOString(), model: row.model ?? null,
    inputTokens: row.inputTokens ?? null, cacheReadTokens: row.cacheReadTokens ?? null,
    cacheWriteTokens: row.cacheWriteTokens ?? null, outputTokens: row.outputTokens ?? null,
    reasoningTokens: row.reasoningTokens ?? null,
    totalTokens: row.totalTokens ?? (row.inputTokens != null && row.outputTokens != null
      ? row.inputTokens + row.outputTokens + (row.cacheReadTokens ?? 0) + (row.cacheWriteTokens ?? 0) : null),
    costAmount: row.costAmount, costCurrency: row.costCurrency, costProvenance: row.costProvenance,
  }])) throw new StapleError("unavailable", "Could not record local usage.");
  return { source: "host", storedCount: 1 };
}
