import { createHash } from "node:crypto";
import { assertVerdict, markCriterion, type CriteriaCheck, type CriterionJudgement } from "../criterion-marks.js";
import { MILESTONE_KIND } from "../milestones.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { listVerdicts } from "../source-verdicts.js";
import type { WorkspaceStore } from "../store.js";
import { type Issue, StapleError } from "../types.js";
import { sourceReviewLine } from "./brief-lines.js";
import { baselineOf, primeStanding, readStanding, sourceName, standingFromMemory, type EdgeStanding, type StandingOptions } from "./standing.js";
import { sourceReviewOriginId } from "./close-decision.js";

export const SOURCE_REVIEW_ORIGIN_KIND = "source_review";

function metadata(edge: EdgeStanding) {
  const { consumer, source, baseline, now, narrowed, watches } = edge;
  return {
    consumerId: consumer.issueId, consumerRef: consumer.identifier,
    sourceRepositoryId: source.ref.repositoryId, sourceIssueId: source.ref.issueId,
    sourceRef: source.ref.identifier, sourceName: sourceName(source),
    fromLabel: baseline.label ?? "?", toLabel: now.revision?.label ?? "?",
    matched: narrowed?.matched ?? null, total: narrowed?.total ?? null, watches,
  };
}
export type SourceReviewMeta = ReturnType<typeof metadata>;

const originOf = (edge: EdgeStanding) => sourceReviewOriginId(edge.consumer.issueId, edge.source.ref);
const inFlight = (edge: EdgeStanding) => !!edge.consumer.claimedBy || edge.consumer.category === "active";
const behind = (edge: EdgeStanding) => edge.state === "behind" && !edge.unread && !edge.narrowed?.spared;
const uncertain = (edge: EdgeStanding) => edge.unread || edge.state === "unknown" || edge.state === "not_tracked_here";

function consumerEdges(store: WorkspaceStore, issueId: string, options?: StandingOptions) {
  const repositoryId = readStoredRepositoryId(store.db);
  return repositoryId ? standingFromMemory(store, { consumers: [{ repositoryId, issueId }] }, options).edges : [];
}

function reviewEdge(store: WorkspaceStore, originId: string, options?: StandingOptions) {
  return consumerEdges(store, originId.split("/")[0]!, options).find(edge => originOf(edge) === originId);
}

export function sourceReviewMeta(store: WorkspaceStore, issue: Pick<Issue, "originKind" | "originId">, options?: StandingOptions) {
  if (issue.originKind !== SOURCE_REVIEW_ORIGIN_KIND || !issue.originId) return null;
  const edge = reviewEdge(store, issue.originId, options);
  return edge ? metadata(edge) : null;
}

/** Git reads stay outside synchronous queue and checkout transactions. */
export async function primeReviewContext(store: WorkspaceStore, ref?: string) {
  if (!store.labFlagState("coordination").effective) return;
  if (!ref) return primeStanding([store]);
  const issue = store.getIssue(ref);
  const issueId = issue.originKind === SOURCE_REVIEW_ORIGIN_KIND ? issue.originId?.split("/")[0] : issue.id;
  const repositoryId = readStoredRepositoryId(store.db);
  if (issueId && repositoryId) await readStanding(store, { consumers: [{ repositoryId, issueId }] });
}

/** `markCriterion` for a surface that can wait: a milestone's checkpoint is marked with what its sources hold now. */
export async function markAnyCriterion(store: WorkspaceStore, ref: string, position: number, input: CriterionJudgement, actor: string | null): Promise<CriteriaCheck> {
  // Refused before any source is read: the reads below may run git.
  assertVerdict(input.verdict);
  if (store.writeTarget(ref).kind !== MILESTONE_KIND) return markCriterion(store, ref, position, input, actor);
  await primeReviewContext(store);
  const snapshot = input.verdict === "met" && store.labFlagState("coordination").effective
    ? await (await import("./verify.js")).checkpointRevisions(store, ref, position)
    : {};
  return markCriterion(store, ref, position, { ...snapshot, ...input }, actor);
}

function openReviews(store: WorkspaceStore) {
  const rows = store.stmt("SELECT id, origin_id, status FROM issues WHERE origin_kind = ? AND origin_id IS NOT NULL")
    .all(SOURCE_REVIEW_ORIGIN_KIND) as Array<{ id: string; origin_id: string; status: string }>;
  return new Map(rows.filter(row => !store.isResolvedStatus(row.status)).map(row => [row.origin_id, row.id]));
}

// As for scaffolded tasks, offline writers must choose the same UUID before sync.
// A later cycle uses the next ordinal, even after a withdrawal at the same revision.
// The target revision deliberately does not participate: unreviewed moves coalesce.
function reviewTaskId(store: WorkspaceStore, originId: string) {
  const previous = store.stmt("SELECT COUNT(*) AS n FROM issues WHERE origin_kind = ? AND origin_id = ?")
    .get(SOURCE_REVIEW_ORIGIN_KIND, originId)!;
  const hex = createHash("sha256").update(`staple:source-review:${originId}:${previous.n}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** One standing read per queue view, including when several consumers watch the same source. */
export function queueReviews(store: WorkspaceStore) {
  return store.inScope("queue.reviews", () => {
    const result = new Map<string, SourceReviewMeta>();
    if (!store.labFlagState("coordination").effective) return result;
    const open = openReviews(store);
    if (open.size) {
      for (const edge of standingFromMemory(store, { consumers: "local" }).edges) {
        const id = open.get(originOf(edge));
        if (id) result.set(id, metadata(edge));
      }
    }
    return result;
  });
}

export function reviewBrief(store: WorkspaceStore, issue: Issue, options?: StandingOptions): SourceReviewMeta[] {
  if (!store.labFlagState("coordination").effective || store.isResolvedStatus(issue.status)) return [];
  if (issue.originKind === SOURCE_REVIEW_ORIGIN_KIND) {
    const review = sourceReviewMeta(store, issue, options);
    return review ? [review] : [];
  }
  if (!issue.checkoutAgent && !store.isActiveStatus(issue.status)) return [];
  return consumerEdges(store, issue.id, options).filter(behind).map(metadata);
}

/** A cold git cache is not evidence of resolution. answerSource writes its verdict and closes
 * the task in the same mutation, even when no comparison has yet been cached in this process. */
export function assertReviewAnswered(store: WorkspaceStore, originId: string | null) {
  const edge = originId && reviewEdge(store, originId);
  if (!edge || (!behind(edge) && !uncertain(edge))) return;
  if (uncertain(edge)) {
    const { verdict, followUp } = baselineOf(listVerdicts(store.db, {
      consumerIssueIds: [edge.consumer.issueId], sourceRepositoryId: edge.source.ref.repositoryId, sourceIssueId: edge.source.ref.issueId,
    }));
    const answer = followUp ?? verdict;
    if (answer && answer.kind !== "pin" && answer.at === store.journal.mutationAt()) return;
  }
  throw new StapleError("conflict", `Answer ${edge.consumer.identifier} against ${sourceName(edge.source)} with answer_source or staple verify before closing this review.`);
}

/** Load git outside the transaction, then re-read claims, edges and answers under the
 * write lock. The live origin index and sync origin claim both use the same portable key. */
export async function reconcileSourceReviewTasks(store: WorkspaceStore, options: StandingOptions & { actor?: string } = {}) {
  store.assertLabFlag("coordination");
  const actor = options.actor ?? "staple";
  await readStanding(store, { consumers: "local" }, options);
  return store.journaled(() => {
    const result = { created: [] as string[], updated: [] as string[], closed: [] as string[], queued: [] as string[] };
    const stale = openReviews(store);
    const queue = store.queue();
    const plan = queue.entries();
    const queued = new Set(plan.map(row => row.issueId));
    const first = plan.find(row => !row.originKind && ["ready", "unstarted"].includes(store.categoryOf(row.status) ?? ""));
    for (const edge of standingFromMemory(store, { consumers: "local" }, options).edges) {
      const originId = originOf(edge);
      const existing = stale.get(originId);
      if (uncertain(edge)) { stale.delete(originId); continue; }
      if (!behind(edge) || inFlight(edge)) continue;
      stale.delete(originId);
      const review = metadata(edge);
      const title = `Check ${review.consumerRef} against ${review.sourceName} ${review.toLabel}`;
      const description = sourceReviewLine(review)
        + `\nRun staple verify ${review.consumerRef} --source ${review.sourceRef} --expected ${review.toLabel} `
        + "with --evidence, --follow-up or --not-affected --reason.";
      const task = existing ? store.getIssue(existing) : store.createIssue({
        kind: "task", title, description, originKind: SOURCE_REVIEW_ORIGIN_KIND, originId, createdBy: actor, allowDuplicate: true,
      }, { id: reviewTaskId(store, originId) });
      if (!existing) result.created.push(task.identifier);
      else if (task.title !== title || task.description !== description) {
        store.updateIssue(task.id, { title, description }, actor);
        result.updated.push(task.identifier);
      }
      if (!queued.has(task.id)) {
        queue.enqueue(task.id, { before: first?.issueId }, actor);
        result.queued.push(task.identifier);
      }
    }
    for (const id of stale.values()) {
      const task = store.updateIssue(id, { status: store.primaryStatusFor("cancelled") }, actor);
      result.closed.push(task.identifier);
    }
    return result;
  });
}
