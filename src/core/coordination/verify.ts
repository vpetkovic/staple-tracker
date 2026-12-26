import { z } from "zod";
import { stapleHome } from "../../config/home.js";
import { relationScopes } from "../cloud/apply.js";
import { milestoneCheckpointLinks, readTypedEdges } from "../cloud/coordination.js";
import { openDb, openReadOnlyDb } from "../db.js";
import { insertEvent } from "../event-log.js";
import { withHub } from "../hub-read.js";
import { ticketPrefix } from "../ids.js";
import { checkpointIds, checkpointPlacement, checkpointTicket } from "../milestone-checkpoints.js";
import { parseEvidence, type RevisionSnapshot } from "../milestone-goal.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { guardWorkspaceWrites, workspaceSchemaState } from "../schema.js";
import { readSourceRevision, resolveHistoricalRevision, ticketRevision, type SourcePin, type SourceRevision } from "../source-revisions.js";
import { currentPins, hasRevision, listVerdicts, pinResolutionAt, pinnedEdges, readVerdict, writeVerdict,
  type SourceVerdict, type VerdictSource } from "../source-verdicts.js";
import { producerFact } from "../sources.js";
import { WorkspaceStore } from "../store.js";
import { flowRow, onFlow } from "../ticket-flow.js";
import { errorEnvelope, StapleError, type PersonDecision } from "../types.js";
import { readRegistered } from "../workspace-tickets.js";
import { baselineOf, inCoordinatedMilestone, revisionLabel } from "./standing.js";

const text = z.string().trim().min(1);
const revisionRef = z.union([text, z.number().int().nonnegative()]);
const target = z.object({ source: text, expected: revisionRef.optional(), expectedFrom: revisionRef.optional() });
const row = z.object({
  consumer: text, workspace: text.optional(), kind: z.enum(["verify", "not_affected", "follow_up", "withdraw"]),
  evidence: z.array(text.max(8192)).min(1).max(100).optional(),
  reason: text.max(2000).optional(), note: z.string().trim().max(2000).optional(), supersedes: text.optional(),
  // A follow-up ticket's own fields; the title defaults to one naming the consumer and the revision.
  title: text.max(500).optional(), description: z.string().max(65536).optional(), allowDuplicate: z.boolean().optional(),
});
export type Answer = z.infer<typeof row>;
type Target = z.infer<typeof target>;
/** The follow-up ticket a `follow_up` answer filed, in the consumer's workspace. */
export interface FollowUpIssue { id: string; identifier: string; title: string; workspace: string }
type Decision =
  | { status: "recorded" | "replayed"; verdict: SourceVerdict; issue?: FollowUpIssue; warnings?: string[] }
  | { status: "created"; verdict: SourceVerdict; issue: FollowUpIssue; warnings?: string[] }
  | { status: "already_decided"; existing: SourceVerdict };
/** One consumer's outcome in a bulk answer. A refusal never undoes another consumer's write. */
export interface BulkAnswerResult {
  consumer: string;
  workspace: string;
  status: "recorded" | "created" | "replayed" | "already_decided" | "refused";
  issue?: FollowUpIssue;
  verdict?: SourceVerdict;
  existing?: SourceVerdict;
  warnings?: string[];
  error?: ReturnType<typeof errorEnvelope>;
}
const DECIDING = ["verify", "not_affected", "follow_up"] as const;

function reference(value: string, workspace?: string) {
  const parts = value.split(":");
  const ref = parts.pop()!;
  if (!ref || parts.length > 1 || parts[0] === "" || (parts.length && workspace && parts[0] !== workspace)) {
    throw new StapleError("validation", "Supply a ticket or workspace:ticket.");
  }
  return { ref, workspace: parts[0] ?? workspace ?? ticketPrefix(ref) };
}

// Resolve the hub identity before opening a writer. Never run startup migrations
// on a foreign database or follow a registration into a different repository.
async function inWorkspace<T>(local: WorkspaceStore, key: { workspace?: string; repositoryId?: string }, write: boolean,
  use: (store: WorkspaceStore) => T | Promise<T>): Promise<T> {
  const ws = key.workspace;
  const isLocal = key.repositoryId ? key.repositoryId === readStoredRepositoryId(local.db)
    : !ws || ws === local.slug || ws === local.prefix;
  if (isLocal) return use(local);
  const registration = withHub(stapleHome(), null, hub => {
    if (key.repositoryId) return readRegistered(hub, "repository_id", key.repositoryId, (_, info) => info);
    const match = hub.prepare("SELECT prefix FROM workspaces WHERE slug=? OR prefix=? ORDER BY slug=? DESC LIMIT 1").get(ws!, ws!, ws!);
    return match ? readRegistered(hub, "prefix", String(match.prefix), (db, info) => {
      if (write) {
        const state = workspaceSchemaState(db);
        if (state.current !== state.latest) throw new StapleError("conflict", `Open ${info.slug} with a compatible Staple version before writing.`);
      }
      return info;
    }) : null;
  });
  if (!registration) throw new StapleError("not_found", `Workspace ${ws ?? key.repositoryId} is not available here.`);
  const db = write ? openDb(registration.path) : openReadOnlyDb(registration.path);
  try {
    if (write) guardWorkspaceWrites(db);
    if (readStoredRepositoryId(db) !== registration.repositoryId) throw new StapleError("conflict", "Workspace identity changed.");
    return await use(new WorkspaceStore(db, registration.slug, ""));
  } finally { db.close(); }
}

function revisionFields(revision: SourceRevision) {
  return { commit: revision.commit ?? null, digest: revision.digest ?? null,
    tag: revision.tag ?? null, number: revision.number ?? null };
}

type ReviewMode = "decide" | "follow_up" | "withdraw";

async function review(store: WorkspaceStore, input: Target, mode: ReviewMode) {
  const parsed = target.safeParse(input);
  if (!parsed.success) throw new StapleError("validation", "Supply a source ticket and, optionally, its expected revision.");
  const { expected } = parsed.data;
  const key = reference(parsed.data.source);
  return inWorkspace(store, key, false, async producer => {
    const source = checkpointTicket(producer, key.ref);
    if (source.repositoryId !== readStoredRepositoryId(producer.db)) throw new StapleError("validation", "The source belongs to another workspace.");
    const record = producerFact(producer.db, source.issueId)?.source;
    if (!record) throw new StapleError("validation", `${source.identifier} has no source definition.`);
    let { definition } = record;
    let revision = await readSourceRevision(producer, source.issueId);
    // A manual bump or definition edit can land while the revision read yields.
    const latest = producerFact(producer.db, source.issueId)?.source;
    if (latest && latest.version !== record.version) {
      definition = latest.definition;
      revision = await readSourceRevision(producer, source.issueId);
    }
    // An unreleased draft has nothing to verify against yet, but a follow-up can be filed to prepare for it.
    const draft = definition.kind === "tags" && revision.state === "may_be_behind" && !revision.tag;
    if (mode === "decide" && draft) {
      throw new StapleError("validation", "No release yet. Verify and Not affected open after a tagged release.");
    }
    if (mode !== "withdraw" && !draft && !hasRevision(revisionFields(revision))) {
      throw new StapleError("validation", revision.message ?? "No revision to verify.");
    }
    if (expected !== undefined && ![revision.commit, revision.tag, revision.label, revision.number?.toString()].includes(String(expected))) {
      throw new StapleError("revision_conflict",
        `${definition.name} moved to ${revision.label ?? revision.message} while you were reviewing. Nothing was recorded.`,
        { currentRevision: revision });
    }
    return { source, revision, name: definition.name };
  });
}

const modeOf = (kinds: ReadonlyArray<Answer["kind"] | undefined>): ReviewMode =>
  kinds.every(kind => kind === "withdraw") ? "withdraw"
    : kinds.every(kind => kind === "withdraw" || kind === "follow_up") ? "follow_up" : "decide";

function clearingVerdict(store: WorkspaceStore, id: string, source: VerdictSource) {
  const log = listVerdicts(store.db, { consumerIssueIds: [id], sourceRepositoryId: source.repositoryId, sourceIssueId: source.issueId });
  const withdrawn = new Set(log.filter(v => v.kind === "withdraw").map(v => v.supersedes));
  return log.reverse().find(v => (v.kind === "verify" || v.kind === "not_affected") && !withdrawn.has(v.id));
}

function validateEvidence(store: WorkspaceStore, evidence?: string[]) {
  if (!evidence?.length) throw new StapleError("validation", "Verification requires evidence.");
  for (const value of evidence) {
    const parsed = parseEvidence(value, true);
    if (/^https?:/i.test(value) && (parsed.kind !== "url" || !/^https:\/\//i.test(value) || !URL.canParse(value))) {
      throw new StapleError("validation", "Use an https:// URL for CI evidence.");
    }
    if (/^attachment:/i.test(value)) {
      if (parsed.kind !== "attachment") throw new StapleError("validation", "Use attachment:<uuid> for file evidence.");
      if (!store.stmt("SELECT 1 FROM attachments WHERE id=?").get(parsed.target!)) {
        throw new StapleError("not_found", `Evidence ${value} is not in this workspace.`);
      }
    }
    if (parsed.kind === "ticket") checkpointTicket(store, parsed.ref!);
  }
}

type Review = Awaited<ReturnType<typeof review>>;
async function applyAnswer(store: WorkspaceStore, review: Review, raw: Answer, actor: string, person?: PersonDecision) {
  let workspace = raw?.workspace ?? store.slug;
  try {
    const parsed = row.safeParse(raw);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0] ?? "answer";
      throw new StapleError("validation", `Invalid ${field}. Supply a ticket, decision and non-empty evidence or reason.`);
    }
    const answer = parsed.data;
    const key = reference(answer.consumer, answer.workspace);
    workspace = key.workspace ?? store.slug;
    const written = await inWorkspace(store, key, true, consumer => {
      workspace = consumer.slug;
      return answer.kind === "follow_up"
        ? writeFollowUp(consumer, key.ref, review, answer, actor)
        : { decision: writeAnswer(consumer, key.ref, review, answer, actor, person), consumer: null };
    });
    const decision: Decision = written.decision;
    // Milestones in other workspaces that reference the consumer gain the follow-up too, each
    // in its own write: one that cannot be written leaves the follow-up filed and says so.
    if (written.consumer && "issue" in decision && decision.issue) {
      const warnings = await referenceFollowUp(store, written.consumer, decision.issue, actor);
      if (warnings.length) decision.warnings = [...decision.warnings ?? [], ...warnings];
    }
    return { workspace, decision };
  } catch (error) {
    return { workspace, error };
  }
}

function writeAnswer(consumer: WorkspaceStore, ref: string, review: Review, answer: Answer, actor: string, person?: PersonDecision) {
  consumer.assertLabFlag("coordination");
  return consumer.journaled((): Decision => {
    const { id } = consumer.writeTarget(ref);
    const { source, revision } = review;
    if (!pinnedEdges(consumer.db, id).some(edge => edge.source.repositoryId === source.repositoryId && edge.source.issueId === source.issueId)) {
      throw new StapleError("validation", `${ref} needs a contract or may-affect relation to ${source.identifier}.`);
    }
    const { kind, supersedes, evidence, note, reason } = answer;
    const base = { consumer: id, source, kind, ...revisionFields(revision) };
    if (kind === "withdraw") {
      if (!person) throw new StapleError("forbidden", "Only a person can withdraw a verdict.");
      if (!supersedes) throw new StapleError("validation", "Name the verdict to withdraw.");
      const prior = readVerdict(consumer.db, supersedes);
      if (!prior || prior.consumerIssueId !== id || prior.sourceRepositoryId !== source.repositoryId || prior.sourceIssueId !== source.issueId) {
        throw new StapleError("not_found", "The verdict is not on this ticket and source.");
      }
      if (prior.kind === "withdraw" || prior.kind === "pin") throw new StapleError("validation", "Choose an answer to withdraw.");
      const withdrawn = listVerdicts(consumer.db, { consumerIssueIds: [id], kinds: ["withdraw"] }).find(v => v.supersedes === supersedes);
      if (withdrawn) return { status: "replayed", verdict: withdrawn };
      const verdict = writeVerdict(consumer, { ...base, supersedes, reason }, actor);
      // The retraction seam's own record (`retract.ts`): who withdrew what, from which surface.
      insertEvent(consumer.db, {
        kind: "verdict_withdrawn", issueId: id, actor: verdict.actor,
        payload: { verdictId: verdict.id, supersedes, withdrawnKind: prior.kind, source: { ...source }, reason: verdict.reason,
          actor: verdict.actor, via: person.via },
      });
      return { status: "recorded", verdict };
    }
    if (kind === "verify") validateEvidence(consumer, evidence);
    if (kind === "not_affected" && !reason) throw new StapleError("validation", "Not affected requires a reason.");
    const existing = clearingVerdict(consumer, id, source);
    if (existing && existing.commit === base.commit && existing.digest === base.digest &&
      existing.tag === base.tag && existing.number === base.number) {
      if (existing.kind === kind) return { status: "replayed", verdict: existing };
      if (existing.actor !== actor.trim()) return { status: "already_decided", existing };
    }
    // The verdict wire format has one optional explanation field, also used for a verification note.
    const verdict = writeVerdict(consumer, { ...base, evidence, reason: kind === "verify" ? note : reason }, actor);
    closeSourceReviews(consumer, id, source, verdict, actor);
    return { status: "recorded", verdict };
  });
}

const sameRevision = (a: SourceRevision | SourceVerdict, b: ReturnType<typeof revisionFields>) =>
  (a.commit ?? null) === b.commit && (a.digest ?? null) === b.digest && (a.tag ?? null) === b.tag && (a.number ?? null) === b.number;

/** What a follow-up is keyed by: one ticket per source revision and consumer, however often it is retried. */
export function followUpKey(source: VerdictSource, revision: SourceRevision | ReturnType<typeof revisionFields>, consumerIssueId: string) {
  const identity = revision.commit ?? revision.tag ?? (revision.number != null ? "r" + revision.number : "draft");
  return `follow-up:${source.repositoryId}/${source.issueId}@${identity}:${consumerIssueId}`;
}

/** The `origin_id` of a review task about one consumer and one source (`origin_kind` `source_review`). */
export function sourceReviewOriginId(consumerIssueId: string, source: Pick<VerdictSource, "repositoryId" | "issueId">) {
  return `${consumerIssueId}/${source.repositoryId}/${source.issueId}`;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, match => "\\" + match);

/** A recorded answer settles the review task asking for it: close any still open, saying which answer. */
function closeSourceReviews(consumer: WorkspaceStore, consumerIssueId: string, source: VerdictSource, verdict: SourceVerdict, actor: string) {
  const key = sourceReviewOriginId(consumerIssueId, source);
  const rows = consumer.stmt(`SELECT id, status FROM issues WHERE origin_kind = 'source_review'
      AND (origin_id = ? OR origin_id LIKE ? ESCAPE '\\' OR origin_id LIKE ? ESCAPE '\\')`)
    .all(key, escapeLike(key) + "@%", escapeLike(key) + "/%") as Array<{ id: string; status: string }>;
  const open = rows.filter(row => !consumer.isResolvedStatus(row.status));
  if (!open.length) return;
  const words = verdict.kind === "verify" ? "Verified" : verdict.kind === "not_affected" ? "Not affected" : "Follow-up filed";
  const at = revisionLabel(verdict);
  const done = consumer.primaryStatusFor("done");
  for (const row of open) {
    // One on a flow is finished by its outcomes, with this answer to show for it.
    const closes = !onFlow(consumer, flowRow(consumer.db, row.id));
    consumer.addComment(row.id, `${words} for ${verdict.sourceIdentifier}${at ? ` at ${at}` : ""} by ${verdict.actor}.${closes ? " Closing this review." : ""}`, actor, "system");
    if (closes) consumer.updateIssue(row.id, { status: done }, actor);
  }
}

/** The newest answer still standing on an edge: a verification, a not-affected or a follow-up. */
function standingAnswer(store: WorkspaceStore, id: string, source: VerdictSource) {
  const log = listVerdicts(store.db, { consumerIssueIds: [id], sourceRepositoryId: source.repositoryId, sourceIssueId: source.issueId });
  const withdrawn = new Set(log.filter(v => v.kind === "withdraw").map(v => v.supersedes));
  return log.reverse().find(v => (DECIDING as readonly string[]).includes(v.kind) && !withdrawn.has(v.id));
}

type ConsumerLink = { repositoryId: string; issueId: string; identifier: string };

function followUpIssue(consumer: WorkspaceStore, id: string): FollowUpIssue | undefined {
  const row = consumer.stmt("SELECT id, identifier, title FROM issues WHERE id = ?").get(id) as Omit<FollowUpIssue, "workspace"> | undefined;
  return row ? { ...row, workspace: consumer.slug } : undefined;
}

/**
 * File a follow-up for a consumer that is behind (DESIGN-SPEC §4.10): a new ticket in the
 * consumer's workspace, found in the consumer, on the same edge to the producer, in every
 * coordinated milestone of that workspace holding the consumer, and the `follow_up` verdict
 * naming it. The consumer itself is never reopened. Keyed by revision and consumer, so a
 * retry replays the same ticket and verdict.
 */
function writeFollowUp(consumer: WorkspaceStore, ref: string, review: Review, answer: Answer, actor: string):
  { decision: Decision; consumer: ConsumerLink | null } {
  consumer.assertLabFlag("coordination");
  const own = readStoredRepositoryId(consumer.db);
  if (!own) throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
  return consumer.journaled(() => {
    const issue = consumer.writeTarget(ref);
    const { source, revision, name } = review;
    const edge = pinnedEdges(consumer.db, issue.id).find(item => item.source.repositoryId === source.repositoryId && item.source.issueId === source.issueId);
    if (!edge) throw new StapleError("validation", `${ref} needs a contract or may-affect relation to ${source.identifier}.`);
    const fields = revisionFields(revision);
    const link = { repositoryId: own, issueId: issue.id, identifier: issue.identifier };
    const existing = standingAnswer(consumer, issue.id, source);
    if (existing && sameRevision(existing, fields)) {
      if (existing.kind === "follow_up") {
        return { decision: { status: "replayed", verdict: existing, issue: followUpIssue(consumer, existing.followUpIssueId!) }, consumer: link };
      }
      if (existing.actor !== actor.trim()) return { decision: { status: "already_decided", existing }, consumer: null };
    }
    const label = revision.label ?? revisionLabel(fields) ?? "draft";
    const created = consumer.createIssueResult({
      title: answer.title ?? `Follow up ${issue.identifier} for ${name} ${label}`,
      description: answer.description ?? null,
      foundIn: issue.id,
      idempotencyKey: followUpKey(source, fields, issue.id),
      allowDuplicate: answer.allowDuplicate ?? false,
      createdBy: actor,
    });
    const followUp = created.issue;
    // The same edge to the producer, unpinned until the follow-up's own checkout pins it.
    consumer.relation("set", {
      producer: source.repositoryId === own ? source.issueId : source.identifier, consumer: followUp.id, type: edge.type,
    }, actor);
    copyEdgeScope(consumer, issue.id, followUp.id, source, actor);
    addToLocalMilestones(consumer, own, issue.id, followUp.id, actor);
    const verdict = writeVerdict(consumer, { consumer: issue.id, source, kind: "follow_up", ...fields,
      followUpIssueId: followUp.id, reason: answer.note || undefined }, actor);
    closeSourceReviews(consumer, issue.id, source, verdict, actor);
    const filed = followUpIssue(consumer, followUp.id)!;
    return { decision: created.replayed ? { status: "replayed", verdict, issue: filed } : { status: "created", verdict, issue: filed }, consumer: link };
  });
}

function hasColumn(store: WorkspaceStore, table: string, column: string) {
  return (store.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === column);
}

/** A scoped edge stays scoped on its follow-up. */
function copyEdgeScope(consumer: WorkspaceStore, from: string, to: string, source: VerdictSource, actor: string) {
  const own = readStoredRepositoryId(consumer.db);
  const foreign = source.repositoryId !== own;
  if (!foreign && !hasColumn(consumer, "relations", "scope")) return;
  const scope = foreign
    ? (consumer.stmt("SELECT scope FROM foreign_relations WHERE local_issue_id = ? AND other_repository_id = ? AND other_issue_id = ?")
      .get(from, source.repositoryId, source.issueId) as { scope: string | null } | undefined)?.scope
    : (consumer.db.prepare("SELECT scope FROM relations WHERE blocked_id = ? AND blocker_id = ? AND type IN ('contract', 'may-affect')")
      .get(from, source.issueId) as { scope: string | null } | undefined)?.scope;
  if (scope == null) return;
  if (foreign) {
    consumer.stmt("UPDATE foreign_relations SET scope = ? WHERE local_issue_id = ? AND other_repository_id = ? AND other_issue_id = ?")
      .run(scope, to, source.repositoryId, source.issueId);
  } else {
    consumer.db.prepare("UPDATE relations SET scope = ? WHERE blocked_id = ? AND blocker_id = ? AND type IN ('contract', 'may-affect')")
      .run(scope, to, source.issueId);
  }
  const payload = { typed: readTypedEdges(consumer.db, to), ...(!foreign ? { scope: relationScopes(consumer.db, to) } : {}) };
  consumer.journal.record({ entity: "relation", entityId: to, verb: "update", payload, actor });
}

/** Coordinated milestones of the consumer's own workspace holding it: as a member, or by reference. */
function addToLocalMilestones(consumer: WorkspaceStore, own: string, consumerId: string, followUpId: string, actor: string) {
  const milestones = consumer.milestones();
  const member = consumer.stmt("SELECT milestone_id AS id FROM milestone_members WHERE issue_id = ?").get(consumerId) as { id: string } | undefined;
  if (member && inCoordinatedMilestone(consumer.db, member.id)) milestones.addMember(member.id, followUpId, {}, actor);
  const referencing = consumer.stmt("SELECT milestone_id AS id FROM milestone_refs WHERE repository_id = ? AND issue_id = ?")
    .all(own, consumerId) as Array<{ id: string }>;
  for (const { id } of referencing) {
    if (member?.id === id) continue;
    milestones.addMember(id, followUpId, { reference: true }, actor);
  }
}

/** Every repository this computer knows, as the hub lists them, and this one. */
function knownRepositories(store: WorkspaceStore): string[] {
  const own = readStoredRepositoryId(store.db);
  const listed = withHub(stapleHome(), [] as string[], hub => (hub.prepare(
    "SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id IS NOT NULL ORDER BY id").all() as Array<{ id: string }>).map(row => row.id));
  return [...new Set([...(own ? [own] : []), ...listed])];
}

/**
 * Milestones in other workspaces that reference the consumer reference its follow-up too.
 * Each is its own write; one that fails is reported, and a retry adds what is still missing.
 */
async function referenceFollowUp(store: WorkspaceStore, consumer: ConsumerLink, followUp: FollowUpIssue, actor: string): Promise<string[]> {
  const warnings: string[] = [];
  for (const repositoryId of knownRepositories(store)) {
    if (repositoryId === consumer.repositoryId) continue;
    let ids: string[] | null;
    try {
      ids = await available(store, repositoryId, owner => (owner.stmt(
        "SELECT milestone_id AS id FROM milestone_refs WHERE repository_id = ? AND issue_id = ?")
        .all(consumer.repositoryId, consumer.issueId) as Array<{ id: string }>).map(row => row.id));
    } catch { ids = null; }
    if (!ids?.length) continue;
    try {
      await inWorkspace(store, { repositoryId }, true, owner => {
        if (!owner.labFlagState("coordination").effective) return;
        for (const id of ids!) owner.milestones().addMember(id, followUp.identifier, { reference: true }, actor);
      });
    } catch (error) {
      warnings.push(`${followUp.identifier} was not added to a milestone referencing ${consumer.identifier}: ${errorEnvelope(error).message}`);
    }
  }
  return warnings;
}

export async function answerSource(store: WorkspaceStore, input: Target & Answer, actor: string, person?: PersonDecision) {
  const current = await review(store, input, modeOf([input.kind]));
  const result = await applyAnswer(store, current, input, actor, person);
  if (!result.decision) throw result.error;
  return result.decision;
}

export function verifySource(store: WorkspaceStore, input: Target & Omit<Answer, "kind"> & { kind?: "verify" }, actor: string) {
  return answerSource(store, { ...input, kind: "verify" }, actor);
}

/** One source snapshot for the selection. Each consumer commits independently, including across repositories. */
export async function bulkAnswerSource(store: WorkspaceStore, input: Target & { answers: Answer[] }, actor: string, person?: PersonDecision) {
  if (!Array.isArray(input.answers) || !input.answers.length) throw new StapleError("validation", "Supply at least one answer.");
  const current = await review(store, input, modeOf(input.answers.map(a => a?.kind)));
  await assertSameBase(store, current, input.answers, input.expectedFrom);
  const results: BulkAnswerResult[] = [];
  for (const answer of input.answers) {
    const { workspace, decision, error } = await applyAnswer(store, current, answer, actor, person);
    if (decision?.status === "already_decided") {
      results.push({ consumer: answer.consumer, workspace, status: decision.status, verdict: decision.existing, existing: decision.existing });
    } else if (decision) {
      results.push({ consumer: answer.consumer, workspace, status: decision.status, verdict: decision.verdict,
        ...(decision.issue ? { issue: decision.issue } : {}), ...(decision.warnings?.length ? { warnings: decision.warnings } : {}) });
    } else {
      results.push({ consumer: answer?.consumer, workspace, status: "refused", error: errorEnvelope(error) });
    }
  }
  const { source, revision } = current;
  return { source, revision, results };
}

const matchesRevision = (revision: Partial<SourceRevision> & { label?: string | null }, expected: string | number) =>
  [revision.commit, revision.tag, revision.label, revision.number?.toString(), revision.number != null ? "r" + revision.number : undefined]
    .includes(String(expected));

/**
 * A bulk answer is one review of one change (ENGINEERING-REVIEW C10): every selected consumer
 * must stand at the same revision, or at `expectedFrom` when given. A consumer whose revision
 * is not recorded yet cannot be compared and is let through.
 */
async function assertSameBase(store: WorkspaceStore, review: Review, answers: Answer[], expectedFrom?: string | number) {
  const deciding = answers.filter(answer => answer && (DECIDING as readonly string[]).includes(answer.kind));
  if (deciding.length < 2 && expectedFrom === undefined) return;
  let first: { key: string } | null = null;
  for (const answer of deciding) {
    let key: ReturnType<typeof reference>;
    try { key = reference(answer.consumer, answer.workspace); } catch { continue; }
    const base = await inWorkspace(store, key, false, consumer => {
      const issue = consumer.writeTarget(key.ref);
      const { verdict, basis } = baselineOf(listVerdicts(consumer.db, {
        consumerIssueIds: [issue.id], sourceRepositoryId: review.source.repositoryId, sourceIssueId: review.source.issueId,
      }));
      return verdict && hasRevision(verdict) ? { identifier: issue.identifier, verdict, basis } : null;
    }).catch(() => null);
    // Already answered at this revision (a retry after a partial bulk): it replays, it does not review.
    if (!base || (base.basis !== "pin" && sameRevision(base.verdict, revisionFields(review.revision)))) continue;
    const label = revisionLabel(base.verdict) ?? "another revision";
    const refusal = () => new StapleError("conflict",
      `${base.identifier} was ${base.basis === "pin" ? "started" : "verified"} at ${label}, review it on its own.`,
      { consumer: base.identifier, base: label });
    if (expectedFrom !== undefined) {
      if (!matchesRevision({ ...base.verdict, label }, expectedFrom)) throw refusal();
      continue;
    }
    const { commit, digest, number, tag } = base.verdict;
    const keyOf = JSON.stringify([commit, digest, number, tag]);
    if (!first) first = { key: keyOf };
    else if (first.key !== keyOf) throw refusal();
  }
}

export function answerRefs(store: WorkspaceStore, refs: string | string[], target: Target, answer: Omit<Answer, "consumer">, actor: string) {
  if (typeof refs === "string") return answerSource(store, { ...target, ...answer, consumer: refs }, actor);
  return bulkAnswerSource(store, { ...target, answers: refs.map(consumer => ({ ...answer, consumer })) }, actor);
}

function pinnedBaselines(store: WorkspaceStore, id: string, includePending = false) {
  const pins = currentPins(store.db, [id]);
  return pinnedEdges(store.db, id).flatMap(({ source }) => {
    const pin = pins.find(v => v.sourceIssueId === source.issueId && v.sourceRepositoryId === source.repositoryId);
    if (!pin || (!includePending && !hasRevision(pin))) return [];
    const answer = clearingVerdict(store, id, source);
    return [{ source, pin, answer }];
  });
}

function closeDecision(sources: string[], reason?: string) {
  if (!sources.length) return undefined;
  if (typeof reason !== "string" || !reason.trim()) {
    throw new StapleError("conflict", `Behind ${sources.join(", ")}. Supply a reason to mark done (--behind-reason).`, { sources });
  }
  return { reason: reason.trim(), sources };
}

// A direct, synchronous store write can also check its own non-git sources.
// Foreign and git comparisons are supplied by the async write surfaces.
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

// A workspace missing on this machine cannot confirm drift.
async function available<T>(store: WorkspaceStore, repositoryId: string, read: (store: WorkspaceStore) => T | Promise<T>) {
  try { return await inWorkspace(store, { repositoryId }, false, read); }
  catch (error) {
    if (error instanceof StapleError && error.code === "not_found") return null;
    throw error;
  }
}

/** Compare both baselines so neither a stale answer nor an old pin alone can force a reason. */
export async function assertCloseBehindReason(store: WorkspaceStore, ref: string, reason?: string) {
  if (!store.labFlagState("coordination").effective) return;
  const issue = store.writeTarget(ref);
  if (store.categoryOf(issue.status) === "done") return;
  const sources = [];
  for (const { source, pin, answer } of pinnedBaselines(store, issue.id, true)) {
    const behind = await available(store, source.repositoryId, async producer => {
      const fact = producerFact(producer.db, source.issueId);
      const def = fact?.source?.definition;
      if (!def || fact?.contested) return;
      let effectivePin: SourcePin | null = hasRevision(pin) ? pin : null;
      if (!effectivePin) {
        const at = pinResolutionAt(pin, fact?.source?.agreement?.at ?? null);
        if (!at) return;
        if ("repository" in def) {
          effectivePin = await resolveHistoricalRevision(def, at);
        } else {
          const hist = ticketRevision(producer, source.issueId, def.kind).history ?? [];
          const atMs = Date.parse(at);
          const count = hist.filter(item => Date.parse(item.at) <= atMs).length;
          effectivePin = count > 0 ? { number: count } : null;
        }
        if (!effectivePin) return;
      }
      const revision = await readSourceRevision(producer, source.issueId, effectivePin);
      if (revision.state !== "behind") return;
      if (answer && (await readSourceRevision(producer, source.issueId, answer)).state !== "behind") return;
      return def.name;
    });
    if (behind) sources.push(behind);
  }
  return closeDecision(sources, reason);
}

export async function checkCompletion(store: WorkspaceStore, ref: string, status?: string, reason?: string) {
  if (!status || store.categoryOf(status) !== "done") return {};
  return { behindReason: reason, closedBehind: await assertCloseBehindReason(store, ref, reason) };
}

/** Follow checkpoint identity across edits and store each readable source once, even when several tickets use it. */
export async function checkpointRevisions(store: WorkspaceStore, ref: string, position: number) {
  if (typeof ref !== "string" || !ref.trim()) return { criterionId: undefined, revisions: [] as RevisionSnapshot[] };
  const prefix = ticketPrefix(ref);
  if (prefix && prefix !== store.prefix) return { criterionId: undefined, revisions: [] as RevisionSnapshot[] };
  let goal;
  try {
    goal = store.writeTarget(ref);
  } catch (error) {
    if (error instanceof StapleError && error.code === "not_found") {
      return { criterionId: undefined, revisions: [] as RevisionSnapshot[] };
    }
    throw error;
  }
  if (goal.kind !== "milestone") return { criterionId: undefined, revisions: [] as RevisionSnapshot[] };
  const words = goal.acceptanceCriteria ?? [];
  const ids = checkpointIds(goal.id, words);
  const sources = new Map<string, VerdictSource>();
  for (const link of milestoneCheckpointLinks(store.db, goal.id)) {
    if (checkpointPlacement(link, words, ids) !== position) continue;
    const edges = await available(store, link.repositoryId, consumer => pinnedEdges(consumer.db, link.issueId));
    for (const { source } of edges ?? []) sources.set(source.repositoryId + "/" + source.issueId, source);
  }
  const revisions: RevisionSnapshot[] = [];
  for (const source of sources.values()) {
    const current = await available(store, source.repositoryId, producer => readSourceRevision(producer, source.issueId));
    if (!current || !hasRevision(revisionFields(current))) continue;
    revisions.push({ sourceRepositoryId: source.repositoryId, sourceIssueId: source.issueId,
      sourceIdentifier: source.identifier, ...revisionFields(current) });
  }
  return { criterionId: ids[position - 1], revisions };
}
