import { StapleError } from "../types.js";
import type { ExternalItem, ExternalPage, ProviderReadOptions } from "./contracts.js";
import { contains, targetFilter, type MappingTarget } from "./mapping.js";
import { externalItemKey, type IntegrationReader } from "./provider.js";

export type DiscoveredIssue = ExternalItem & { discovery: NonNullable<ExternalItem["discovery"]> };

/**
 * Change time bounds the remote read. Creation time decides membership. These clocks
 * are distinct so edits cannot surface pre-activation history, and a status change
 * to an already discovered report can still reach the reconciler.
 */
export async function discoverIssuePage(
  reader: Pick<IntegrationReader, "search">,
  target: MappingTarget,
  window: { activatedAt: string; updatedSince: string; cursor?: string },
  options?: ProviderReadOptions,
): Promise<ExternalPage<DiscoveredIssue>> {
  const start = Date.parse(window.activatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(Date.parse(window.updatedSince))) {
    throw new StapleError("validation", "Discovery needs a valid activation time and checkpoint.");
  }
  const page = await reader.search("issue", {
    text: "", ...targetFilter(target), updatedSince: window.updatedSince, cursor: window.cursor,
  }, options);
  if (page.nextCursor !== null && page.nextCursor === window.cursor) {
    throw new StapleError("cursor_invalid", "Issue discovery received a repeated cursor.");
  }
  const distinct = new Map<string, DiscoveredIssue>();
  for (const item of page.items) {
    const { discovery } = item;
    if (item.ref.kind !== "issue" || !contains(target, item) || !discovery || !Number.isFinite(Date.parse(discovery.openedAt))) {
      throw new StapleError("unavailable", "The provider returned incomplete or out-of-scope issue data. Refresh to retry.");
    }
    if (Date.parse(discovery.openedAt) >= start) distinct.set(externalItemKey(item.ref), { ...item, body: null, discovery });
  }
  return { items: [...distinct.values()], nextCursor: page.nextCursor };
}
