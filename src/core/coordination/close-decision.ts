import { readStoredRepositoryId } from "../repo-identity.js";
import { ticketRevision } from "../source-revisions.js";
import { currentPins, hasRevision, listVerdicts, pinnedEdges, type VerdictSource } from "../source-verdicts.js";
import { producerFact } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";

export function clearingVerdict(store: WorkspaceStore, id: string, source: VerdictSource) {
  const log = listVerdicts(store.db, { consumerIssueIds: [id], sourceRepositoryId: source.repositoryId, sourceIssueId: source.issueId });
  const withdrawn = new Set(log.filter(v => v.kind === "withdraw").map(v => v.supersedes));
  return log.reverse().find(v => (v.kind === "verify" || v.kind === "not_affected") && !withdrawn.has(v.id));
}

export function pinnedBaselines(store: WorkspaceStore, id: string, includePending = false) {
  const pins = currentPins(store.db, [id]);
  return pinnedEdges(store.db, id).flatMap(({ source }) => {
    const pin = pins.find(v => v.sourceIssueId === source.issueId && v.sourceRepositoryId === source.repositoryId);
    if (!pin || (!includePending && !hasRevision(pin))) return [];
    const answer = clearingVerdict(store, id, source);
    return [{ source, pin, answer }];
  });
}

export function closeDecision(sources: string[], reason?: string) {
  if (!sources.length) return undefined;
  if (typeof reason !== "string" || !reason.trim()) {
    throw new StapleError("conflict", `Behind ${sources.join(", ")}. Supply a reason to mark done (--behind-reason).`, { sources });
  }
  return { reason: reason.trim(), sources };
}

/** The `origin_id` of a review task about one consumer and one source (`origin_kind` `source_review`). */
export function sourceReviewOriginId(consumerIssueId: string, source: Pick<VerdictSource, "repositoryId" | "issueId">) {
  return `${consumerIssueId}/${source.repositoryId}/${source.issueId}`;
}

/**
 * A direct, synchronous store write can also check its own non-git sources.
 * Foreign and git comparisons are supplied by the async write surfaces.
 */
export function localCloseDecision(store: WorkspaceStore, id: string, reason?: string) {
  if (!store.labFlagState("coordination").effective) return;
  const own = readStoredRepositoryId(store.db);
  const sources = pinnedBaselines(store, id).flatMap(({ source, pin, answer }) => {
    if (source.repositoryId !== own) return [];
    const fact = producerFact(store.db, source.issueId);
    const def = fact?.source?.definition;
    if (!def || fact?.contested || "repository" in def) return [];
    const current = ticketRevision(store, source.issueId, def.kind, pin);
    if (current.state !== "behind" || (answer?.number ?? 0) >= (current.number ?? 0)) return [];
    return [def.name];
  });
  return closeDecision(sources, reason);
}
