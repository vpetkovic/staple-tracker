/**
 * The ticket drawer's reads of standing (DESIGN-SPEC §4.6, §4.7): the readiness strip, the
 * notice cards, the Uses rows, the Verification list and the producer's Source card. The web
 * server reads revisions first (`primeIssueStanding`); everything here is synchronous.
 */
import type { DatabaseSync } from "node:sqlite";
import { readStoredRepositoryId } from "../repo-identity.js";
import type { sourceView } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import type { Issue } from "../types.js";
import type { ContractHold, TicketCoordination } from "./resolver.js";
import {
  gatherStanding, inCoordinatedMilestone, loadRevisions, notHere, sourceName, standingFromMemory, ticketReadiness, verificationRecords,
  type AnyNotice, type OverlapNotice, type Standing, type StandingRequest, type TicketFact,
} from "./standing.js";

type Options = { home?: string; openByPath?: ReadonlyMap<string, DatabaseSync>; now?: number };
type FieldOptions = Options & {
  /** Overlap cards from overlap detection; they take their rank among the ticket's notices. */
  overlaps?: readonly OverlapNotice[];
};

function request(store: Pick<WorkspaceStore, "db">, issueId: string, identifier: string): StandingRequest | null {
  const repositoryId = readStoredRepositoryId(store.db);
  if (!repositoryId) return null;
  const ref = { repositoryId, issueId };
  return { consumers: [ref], producers: [{ ...ref, identifier }], checkpoints: [ref] };
}

/** Read the revisions a ticket's drawer needs, off the database, before the synchronous detail. */
export async function primeIssueStanding(store: WorkspaceStore, ref: string, options: Options = {}): Promise<void> {
  const issue = store.getIssue(ref);
  if (issue.kind === "idea") return;
  const wanted = request(store, issue.id, issue.identifier);
  if (wanted) await loadRevisions(gatherStanding(store, wanted, options));
}

/** The standing of one ticket's edges, from the revisions this process last read. */
export function issueStandingOf(store: WorkspaceStore, issue: Pick<Issue, "id" | "identifier">, options: Options = {}): Standing | null {
  const wanted = request(store, issue.id, issue.identifier);
  return wanted ? standingFromMemory(store, wanted, options) : null;
}

type Producer = ReturnType<typeof sourceView>;

/**
 * The drawer's additive fields. `readiness` is null on a ticket with no coordinated milestone,
 * no contract or may-affect edge, no checkpoint and nothing that uses it.
 */
export function issueStandingFields(
  store: WorkspaceStore, issue: Issue, gates: { coordination?: TicketCoordination; contractHolds?: ContractHold[] },
  producer: Producer | null, milestoneId: string | null, options: FieldOptions = {},
) {
  if (issue.kind === "idea") return {};
  const standing = issueStandingOf(store, issue, options);
  if (!standing) return {};
  const ref = { repositoryId: standing.input.own!, issueId: issue.id };
  const uses = standing.uses(ref);
  const source = standing.isSource(ref) ? standing.producer(`${ref.repositoryId}/${ref.issueId}`) : null;
  const checkpoints = standing.checkpoints(ref);
  const shows = uses.length > 0 || !!source || checkpoints.length > 0 || inCoordinatedMilestone(store.db, milestoneId);
  const category = store.categoryOf(issue.status);
  const fact: TicketFact = {
    workspace: store.slug, repositoryId: ref.repositoryId, issueId: issue.id, identifier: issue.identifier, title: issue.title,
    status: issue.status, category, kind: issue.kind, claimedBy: issue.checkoutAgent, checkoutAt: issue.checkoutAt ?? null,
    startedAt: issue.startedAt ?? null, completedAt: issue.completedAt ?? null, cancelledAt: issue.cancelledAt ?? null,
  };
  const coordination = gates.coordination ?? {
    execution: category === "done" ? "Done" : category === "cancelled" ? "Stopped"
      : category === "active" || category === "review" || category === "gated" ? "Running" : "Not started",
    dependencies: category === "blocked" ? "Blocked" : "Clear", waitingOn: [], contracts: [],
  } satisfies TicketCoordination;
  const readiness = shows ? ticketReadiness(standing, fact, {
    ...coordination, holds: (gates.contractHolds ?? []).map(hold => ({
      identifier: hold.identifier, state: hold.state, workspace: hold.workspace, missingWorkspace: hold.missingWorkspace ?? null,
    })),
  }, options.now) : null;
  const notices = standing.notices(ref, options.overlaps ?? []).map(notice => namedWorkspace(notice, gates.contractHolds ?? []));
  const definitionOf = (key: string) => standing.input.sources.get(key)?.fact?.source?.definition;
  return {
    readiness,
    ...(notices.length ? { coordination: { ...gates.coordination, notices } } : {}),
    verifications: verificationRecords(standing, ref),
    ...(uses.length ? { uses: uses.map(edge => {
      const definition = definitionOf(edge.source.key);
      return {
        type: edge.type, source: sourceName(edge.source), ref: edge.source.ref.identifier, workspace: edge.source.ticket?.workspace ?? null,
        kind: definition?.kind ?? null,
        watches: edge.watches, sourceTracks: definition?.kind === "paths" ? definition.paths : definition?.kind === "tags" ? [definition.pattern] : [],
        narrowed: edge.narrowed, followUpRef: edge.followUpRef, verifiedVia: edge.verifiedVia,
        pin: edge.baseline.label, verifiedAt: edge.verifiedAt, revision: edge.now.revision?.label ?? null, state: edge.state, pill: edge.pill,
        compatibility: edge.compatibility, verification: edge.verification, hint: edge.hint, speculative: edge.speculative,
      };
    }) } : {}),
    ...(producer && source ? { producer: {
      ...producer,
      usedBy: producer.usedBy.map(row => {
        const standingRow = source.usedBy.find(item => item.issueId === row.issueId && item.workspace === row.workspace);
        return standingRow ? { ...row, watches: standingRow.watches, narrowed: standingRow.narrowed,
          followUpRef: standingRow.followUpRef, verifiedVia: standingRow.verifiedVia, pin: standingRow.pin, verifiedAt: standingRow.verifiedAt, state: standingRow.state,
          pill: standingRow.pill, compatibility: standingRow.compatibility, speculative: standingRow.speculative } : row;
      }),
      revision: source.revision, revisedAt: source.revisedAt, commit: source.commit, verdict: source.verdict,
      draft: source.draft, lastFetchAt: source.lastFetchAt, history: source.history,
      sparedCount: source.sparedCount, behindCount: source.behindCount, mayBeBehindCount: source.mayBeBehindCount, currentCount: source.currentCount,
      standingIncomplete: source.incomplete,
    } } : {}),
  };
}

/** The hub may still know the name of a producer workspace whose database is gone: say it. */
function namedWorkspace(notice: AnyNotice, holds: readonly ContractHold[]): AnyNotice {
  if (notice.kind !== "workspace_absent") return notice;
  const missing = holds.find(hold => hold.identifier === notice.source.ref && hold.missingWorkspace)?.missingWorkspace;
  return missing ? { ...notice, body: `${notHere(notice.source.ref, missing)}. Staple cannot read its agreement, so this ticket waits.` } : notice;
}
