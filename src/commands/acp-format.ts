import type { AcpUsage } from "../core/telemetry/acp-usage.js";

export function usageLine(row: AcpUsage): string {
  const context = row.context ? `${row.context.used ?? "?"}/${row.context.size ?? "?"}` : "unknown";
  const cost = row.cost ? `${row.cost.amount} ${row.cost.currency}` : "unknown";
  return `${row.harness} session ${row.sessionRef} · context ${context} · cost ${cost} · tokens ${row.totalTokens ?? "unknown"} (${row.reportedTurns} reported turns)`;
}
