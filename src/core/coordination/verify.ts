import { z } from "zod";
import { stapleHome } from "../../config/home.js";
import { milestoneCheckpointLinks } from "../cloud/coordination.js";
import { openDb, openReadOnlyDb } from "../db.js";
import { withHub } from "../hub-read.js";
import { ticketPrefix } from "../ids.js";
import { checkpointIds, checkpointPlacement, checkpointTicket } from "../milestone-checkpoints.js";
import { parseEvidence, type RevisionSnapshot } from "../milestone-goal.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { workspaceSchemaState } from "../schema.js";
import { readSourceRevision, resolveHistoricalRevision, ticketRevision, type SourcePin, type SourceRevision } from "../source-revisions.js";
import { currentPins, hasRevision, listVerdicts, pinResolutionAt, pinnedEdges, readVerdict, writeVerdict,
  type SourceVerdict, type VerdictSource } from "../source-verdicts.js";
import { producerFact } from "../sources.js";
import { WorkspaceStore } from "../store.js";
import { errorEnvelope, StapleError, type PersonDecision } from "../types.js";
import { readRegistered } from "../workspace-tickets.js";

const text = z.string().trim().min(1);
const target = z.object({ source: text, expected: z.union([text, z.number().int().nonnegative()]).optional() });
const row = z.object({
  consumer: text, workspace: text.optional(), kind: z.enum(["verify", "not_affected", "withdraw"]),
  evidence: z.array(text.max(8192)).min(1).max(100).optional(),
  reason: text.max(2000).optional(), note: z.string().trim().max(2000).optional(), supersedes: text.optional(),
});
export type Answer = z.infer<typeof row>;
type Target = z.infer<typeof target>;
type Decision = { status: "recorded" | "replayed"; verdict: SourceVerdict } | { status: "already_decided"; existing: SourceVerdict };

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
    if (readStoredRepositoryId(db) !== registration.repositoryId) throw new StapleError("conflict", "Workspace identity changed.");
    return await use(new WorkspaceStore(db, registration.slug, ""));
  } finally { db.close(); }
}

function revisionFields(revision: SourceRevision) {
  return { commit: revision.commit ?? null, digest: revision.digest ?? null,
    tag: revision.tag ?? null, number: revision.number ?? null };
}

async function review(store: WorkspaceStore, input: Target, withdrawing: boolean) {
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
    if (!withdrawing && definition.kind === "tags" && revision.state === "may_be_behind" && !revision.tag) {
      throw new StapleError("validation", "No release yet. Verify and Not affected open after a tagged release.");
    }
    if (!withdrawing && !hasRevision(revisionFields(revision))) {
      throw new StapleError("validation", revision.message ?? "No revision to verify.");
    }
    if (expected !== undefined && ![revision.commit, revision.tag, revision.label, revision.number?.toString()].includes(String(expected))) {
      throw new StapleError("revision_conflict",
        `${definition.name} moved to ${revision.label ?? revision.message} while you were reviewing. Nothing was recorded.`,
        { currentRevision: revision });
    }
    return { source, revision };
  });
}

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
    const decision = await inWorkspace(store, key, true, consumer => {
      workspace = consumer.slug;
      return writeAnswer(consumer, key.ref, review, answer, actor, person);
    });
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
      return { status: "recorded", verdict: writeVerdict(consumer, { ...base, supersedes, reason }, actor) };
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
    return { status: "recorded", verdict: writeVerdict(consumer, { ...base, evidence, reason: kind === "verify" ? note : reason }, actor) };
  });
}

export async function answerSource(store: WorkspaceStore, input: Target & Answer, actor: string, person?: PersonDecision) {
  const current = await review(store, input, input.kind === "withdraw");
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
  const current = await review(store, input, input.answers.every(a => a?.kind === "withdraw"));
  const results = [];
  for (const answer of input.answers) {
    const { workspace, decision, error } = await applyAnswer(store, current, answer, actor, person);
    if (decision) {
      const verdict = decision.status === "already_decided" ? decision.existing : decision.verdict;
      results.push({ consumer: answer.consumer, workspace, status: decision.status, verdict });
    } else {
      results.push({ consumer: answer?.consumer, workspace, status: "refused" as const, error: errorEnvelope(error) });
    }
  }
  return { ...current, results };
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
  const goal = store.writeTarget(ref);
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
