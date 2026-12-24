/**
 * The consumer's source verdict log (I-STA-12 Phase 2, workspace migration 036).
 *
 * A consumer ticket depends on a source through a `contract` or `may-affect` edge. What it
 * worked and verified against is recorded here as VERDICTS, one append-only row each:
 *
 *  - `pin`          the revision the consumer started from;
 *  - `verify`       checked against a revision, with evidence;
 *  - `not_affected` a source change does not touch the consumer, with a reason;
 *  - `follow_up`    the change is handled by another ticket;
 *  - `withdraw`     retracts an earlier verdict it names in `supersedes`;
 *  - `assessing`    someone is looking, optionally until `expiresAt`.
 *
 * A verdict is never edited. It replicates as the create-only `verdict` entity (protocol 6),
 * keyed by its own UUID, so two devices recording verdicts, on different sources or the same
 * one, only ever add rows and can never clobber each other. A correction is a new verdict
 * naming the old one in `supersedes`.
 *
 * ## Pins
 *
 * A pin is recorded at checkout, one per edge that has none yet. Checkout is the pickup hot
 * path, so it NEVER runs git: a pin starts unresolved (no commit, digest, number or tag) and
 * carries the instant to resolve at in `at`. The first machine that can read the source
 * resolves it (`resolvePendingPins`, git `rev-list -1 --before=<at>`), recording a resolved
 * pin that supersedes the pending one. Two machines resolving concurrently add two resolved
 * pins over the same pending one; readers take the newest current pin, so either answer stands.
 *
 * Two more cases, each with its own basis (stored in `reason`, see `PIN_BASES`):
 *
 *  - an edge added to a ticket that already started (or finished) pins at link time with
 *    `assumed: true`: nobody saw the source when the work began, so Verification reads
 *    "Not verified" until someone verifies;
 *  - a checkout that stepped over an unagreed contract with `--override` records an
 *    `awaiting_agreement` pin. It resolves at nothing until the agreement lands, and then a
 *    pin at `agreement.at` supersedes it (`pinOnAgreement`, `settleAwaitingAgreement`).
 *    `pinResolutionAt` gives the same instant on read, for a reader that has not recorded it.
 */
import { execFile } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { stmt } from "./db.js";
import { insertEvent } from "./event-log.js";
import { withHub } from "./hub-read.js";
import { newId } from "./ids.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import {
  VERDICT_EVENTS,
  VERDICT_KINDS,
  awaitingAgreementPins,
  edgeKey,
  hasRevision,
  insertVerdict,
  payloadSchema,
  pendingPins,
  readVerdict,
  verdictEventKey,
  verdictEventPayload,
  verdictPayload,
  type SourceRevision,
  type SourceVerdict,
  type VerdictInput,
  type VerdictSource,
} from "./source-verdict-records.js";
import { producerFact } from "./sources.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";
import { readRegistered } from "./workspace-tickets.js";

export * from "./source-verdict-records.js";

/** The edge types a consumer pins. A hard blocker carries no revision. */
export const PINNED_EDGE_TYPES = ["contract", "may-affect"] as const;

// ------------------------------------------------------------------ writes

function validated(store: WorkspaceStore, input: VerdictInput, actor: string, at: string): Omit<SourceVerdict, "id"> {
  if (!(VERDICT_KINDS as readonly string[]).includes(input.kind)) {
    throw new StapleError("validation", `A verdict is one of ${VERDICT_KINDS.join(", ")}.`);
  }
  const consumer = store.writeTarget(input.consumer);
  if (consumer.kind === "idea" || consumer.kind === "milestone") {
    throw new StapleError("validation", "Only a ticket records verdicts about its sources.");
  }
  const evidence = input.evidence == null ? null : input.evidence.map(item => item.trim()).filter(Boolean);
  const record = {
    consumerIssueId: consumer.id,
    sourceRepositoryId: input.source.repositoryId,
    sourceIssueId: input.source.issueId,
    sourceIdentifier: input.source.identifier,
    kind: input.kind,
    commit: input.commit ?? null,
    digest: input.digest ?? null,
    number: input.number ?? null,
    tag: input.tag ?? null,
    evidence,
    reason: input.reason?.trim() || null,
    followUpIssueId: input.followUpIssueId ?? null,
    supersedes: input.supersedes ?? null,
    actor: actor.trim(),
    at: input.at ?? at,
    expiresAt: input.expiresAt ?? null,
    assumed: input.assumed ?? false,
  };
  const parsed = payloadSchema.safeParse(record);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") ?? "verdict";
    throw new StapleError("validation", `Invalid verdict field "${field}". Supply an actor, a source, and a commit, digest, number or tag in their formats.`);
  }
  if (record.kind === "verify" && !evidence?.length) {
    throw new StapleError("validation", "A verification needs evidence: a CI run URL, a ticket, a file or a note.");
  }
  if (record.kind === "not_affected" && record.reason === null) {
    throw new StapleError("validation", "Say why the change does not affect this ticket.");
  }
  if (record.kind === "follow_up" && record.followUpIssueId === null) {
    throw new StapleError("validation", "Name the ticket that follows up the change.");
  }
  if (record.kind === "withdraw" && record.supersedes === null) {
    throw new StapleError("validation", "Name the verdict to withdraw.");
  }
  if (record.assumed && record.kind !== "pin") throw new StapleError("validation", "Only a pin can be assumed.");
  if (record.supersedes !== null) {
    const prior = readVerdict(store.db, record.supersedes);
    if (!prior || edgeKey(prior) !== edgeKey(record)) {
      throw new StapleError("not_found", "The superseded verdict is not on this ticket and source.");
    }
  }
  return parsed.data;
}

/**
 * Record one verdict, inside the caller's journaled scope: the row, its event and its
 * create-only `verdict` operation. Returns the verdict as written.
 */
export function writeVerdict(store: WorkspaceStore, input: VerdictInput, actor: string): SourceVerdict {
  const recordedAt = store.journal.mutationAt();
  const verdict: SourceVerdict = { id: newId(), ...validated(store, input, actor, recordedAt) };
  insertVerdict(store.db, verdict);
  insertEvent(store.db, {
    kind: VERDICT_EVENTS[verdict.kind], issueId: verdict.consumerIssueId, actor: verdict.actor,
    payload: verdictEventPayload(store.db, verdict), dedupKey: verdictEventKey(verdict.id), createdAt: recordedAt,
  });
  store.journal.record({ entity: "verdict", entityId: verdict.id, verb: "create", payload: verdictPayload(verdict), actor: verdict.actor });
  return verdict;
}

/** Record one verdict in its own mutation. */
export function recordVerdict(store: WorkspaceStore, input: VerdictInput, actor: string): SourceVerdict {
  return store.journaled(() => writeVerdict(store, input, actor));
}

// ------------------------------------------------------------------ edges and pins

export interface PinnedEdge {
  type: (typeof PINNED_EDGE_TYPES)[number];
  source: VerdictSource;
}

/**
 * The `contract` and `may-affect` edges a consumer holds, local and foreign, by portable
 * identity. A local edge needs this workspace's repository id; without one it has no portable
 * source and is left out.
 */
export function pinnedEdges(db: DatabaseSync, consumerIssueId: string): PinnedEdge[] {
  const own = readStoredRepositoryId(db);
  const local = own === null ? [] : stmt(db, `SELECT r.type, r.blocker_id AS issueId, i.identifier FROM relations r
      JOIN issues i ON i.id = r.blocker_id WHERE r.blocked_id = ? AND r.type IN ('contract', 'may-affect') ORDER BY i.identifier`)
    .all(consumerIssueId) as Array<{ type: PinnedEdge["type"]; issueId: string; identifier: string }>;
  const foreign = stmt(db, `SELECT type, other_repository_id AS repositoryId, other_issue_id AS issueId, other_identifier AS identifier
      FROM foreign_relations WHERE local_issue_id = ? AND type IN ('contract', 'may-affect') ORDER BY other_identifier`)
    .all(consumerIssueId) as Array<{ type: PinnedEdge["type"]; repositoryId: string; issueId: string; identifier: string }>;
  return [
    ...local.map(({ type, issueId, identifier }) => ({ type, source: { repositoryId: own!, issueId, identifier } })),
    ...foreign.map(({ type, ...source }) => ({ type, source })),
  ];
}

function pinnedSources(db: DatabaseSync, consumerIssueId: string): Set<string> {
  const rows = stmt(db, "SELECT DISTINCT source_repository_id AS repositoryId, source_issue_id AS issueId FROM source_verdicts WHERE consumer_issue_id = ? AND kind = 'pin'")
    .all(consumerIssueId) as Array<{ repositoryId: string; issueId: string }>;
  return new Set(rows.map(row => `${row.repositoryId}\n${row.issueId}`));
}

/**
 * Pin every pinned edge of a consumer that has no pin yet, at `at`. Runs inside the
 * checkout's own transaction and reads two indexed tables: no git, no hub, no network.
 * `awaitingAgreement` names the producers (by issue id) whose contract the checkout stepped
 * over with an override: those pins wait for the agreement instead.
 */
export function pinAtCheckout(
  store: WorkspaceStore, consumerIssueId: string, actor: string, at: string, awaitingAgreement: ReadonlySet<string> = new Set(),
): SourceVerdict[] {
  const edges = pinnedEdges(store.db, consumerIssueId);
  if (edges.length === 0) return [];
  const held = pinnedSources(store.db, consumerIssueId);
  const out: SourceVerdict[] = [];
  for (const { type, source } of edges) {
    if (held.has(`${source.repositoryId}\n${source.issueId}`)) continue;
    const waiting = type === "contract" && awaitingAgreement.has(source.issueId);
    out.push(writeVerdict(store, { consumer: consumerIssueId, source, kind: "pin", at, reason: waiting ? "awaiting_agreement" : "checkout" }, actor));
  }
  return out;
}

/** Whether work on a ticket has begun: it was started, or it is already done. */
function hasStarted(store: WorkspaceStore, issueId: string): boolean {
  const row = stmt(store.db, "SELECT status, started_at FROM issues WHERE id = ?").get(issueId) as { status: string; started_at: string | null } | undefined;
  if (!row) return false;
  const category = store.categoryOf(row.status);
  if (category === "cancelled") return false;
  return row.started_at !== null || category === "done";
}

/**
 * An edge added to a ticket that already started pins at link time, flagged assumed: the
 * work began without anyone seeing this source, so Verification reads Not verified. Nothing
 * for a ticket not yet started (its checkout pins) or an edge already pinned.
 */
export function pinLinkedEdge(store: WorkspaceStore, consumerIssueId: string, source: VerdictSource, actor: string): SourceVerdict | null {
  if (!hasStarted(store, consumerIssueId)) return null;
  if (pinnedSources(store.db, consumerIssueId).has(`${source.repositoryId}\n${source.issueId}`)) return null;
  return writeVerdict(store, { consumer: consumerIssueId, source, kind: "pin", reason: "linked", assumed: true }, actor);
}

/**
 * The agreement landed: pin at `agreementAt` over the consumer's awaiting-agreement pin on
 * this source. Null when there is none to settle (it was settled, or never waited).
 */
export function pinOnAgreement(store: WorkspaceStore, pin: SourceVerdict, agreementAt: string, actor: string): SourceVerdict | null {
  const current = awaitingAgreementPins(store.db, [pin.consumerIssueId]).find(item => edgeKey(item) === edgeKey(pin));
  if (!current) return null;
  return writeVerdict(store, {
    consumer: current.consumerIssueId,
    source: { repositoryId: current.sourceRepositoryId, issueId: current.sourceIssueId, identifier: current.sourceIdentifier },
    kind: "pin", at: agreementAt, reason: "agreement", supersedes: current.id,
  }, actor);
}

/** Where a producer's agreement stands, as `settleAwaitingAgreement` reads it: its instant, or null. */
export type AgreementLookup = (source: VerdictSource) => string | null;

/**
 * Producer agreements as this machine can read them: a local producer from this database, a
 * foreign one from its registered workspace through the hub. Unreadable reads null, so a
 * pin keeps waiting rather than guessing.
 */
export function agreementLookup(store: WorkspaceStore, home = stapleHome()): AgreementLookup {
  const own = readStoredRepositoryId(store.db);
  return (source) => {
    const read = (db: DatabaseSync) => {
      const fact = producerFact(db, source.issueId);
      return fact?.state === "agreed" ? fact.source?.agreement?.at ?? null : null;
    };
    if (source.repositoryId === own) return read(store.db);
    return withHub(home, null, hub => readRegistered(hub, "repository_id", source.repositoryId, read, { home }));
  };
}

/** Pin every awaiting-agreement pin whose producer is agreed now, at the agreement. */
export function settleAwaitingAgreement(store: WorkspaceStore, actor: string, lookup: AgreementLookup = agreementLookup(store)): SourceVerdict[] {
  const waiting = awaitingAgreementPins(store.db);
  if (waiting.length === 0) return [];
  const agreed = waiting.flatMap(pin => {
    const at = lookup({ repositoryId: pin.sourceRepositoryId, issueId: pin.sourceIssueId, identifier: pin.sourceIdentifier });
    return at === null ? [] : [{ pin, at }];
  });
  if (agreed.length === 0) return [];
  return store.journaled(() => agreed.flatMap(({ pin, at }) => pinOnAgreement(store, pin, at, actor) ?? []));
}

/** A local producer was agreed (`sources.ts`): settle this workspace's pins waiting on it. */
export function settleLocalAgreement(store: WorkspaceStore, producerIssueId: string, agreementAt: string, actor: string): SourceVerdict[] {
  const own = readStoredRepositoryId(store.db);
  if (own === null) return [];
  return awaitingAgreementPins(store.db)
    .filter(pin => pin.sourceRepositoryId === own && pin.sourceIssueId === producerIssueId)
    .flatMap(pin => pinOnAgreement(store, pin, agreementAt, actor) ?? []);
}

// ------------------------------------------------------------------ lazy resolution

/** Resolves a pending pin to a revision, or null when this machine cannot read its source. */
export type PinResolver = (pin: SourceVerdict) => Promise<SourceRevision | null>;

/**
 * Record a resolved pin over a pending one. Idempotent in effect: a pin that is no longer
 * current (resolved here or elsewhere first) is left alone and null comes back.
 */
export function resolvePendingPin(store: WorkspaceStore, pinId: string, resolved: SourceRevision, actor: string): SourceVerdict | null {
  if (!hasRevision(resolved)) throw new StapleError("validation", "A resolved pin needs a commit, digest, number or tag.");
  return store.journaled(() => {
    const pin = readVerdict(store.db, pinId);
    if (!pin || pin.kind !== "pin") throw new StapleError("not_found", `No pin ${pinId}.`);
    if (!pendingPins(store.db, [pin.consumerIssueId]).some(item => item.id === pin.id)) return null;
    return writeVerdict(store, {
      consumer: pin.consumerIssueId,
      source: { repositoryId: pin.sourceRepositoryId, issueId: pin.sourceIssueId, identifier: pin.sourceIdentifier },
      kind: "pin", ...resolved, at: pin.at, reason: "resolved", supersedes: pin.id, assumed: pin.assumed,
    }, actor);
  });
}

/**
 * Resolve every pending pin this machine can read. The resolver runs OUTSIDE any transaction
 * (it may run git); each answer is then recorded in its own short mutation.
 */
export async function resolvePendingPins(store: WorkspaceStore, resolver: PinResolver, actor: string): Promise<SourceVerdict[]> {
  const out: SourceVerdict[] = [];
  for (const pin of pendingPins(store.db)) {
    const resolved = await resolver(pin);
    if (resolved === null || !hasRevision(resolved)) continue;
    const written = resolvePendingPin(store, pin.id, resolved, actor);
    if (written) out.push(written);
  }
  return out;
}

/**
 * The commit a ref pointed at, at an instant: `git rev-list -1 --before=<at> <ref>`, run
 * asynchronously (never on a request or pickup thread) against a git directory. Null when
 * the ref has no commit that old or the repository cannot be read. Staple never fetches.
 */
export function commitBefore(gitDir: string, ref: string, at: string, timeoutMs = 10_000): Promise<string | null> {
  if (ref.startsWith("-")) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("git", ["--git-dir", gitDir, "rev-list", "-1", `--before=${at}`, ref, "--"], { timeout: timeoutMs }, (error, stdout) => {
      const sha = String(stdout).trim();
      resolve(error || !/^[0-9a-f]{7,64}$/.test(sha) ? null : sha);
    });
  });
}
