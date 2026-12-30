/**
 * Where work stands against the sources it was built and verified against (I-STA-12 Phase 2,
 * STA-797): per-edge Compatibility, per-ticket Verification, the five-cell readiness strip,
 * the drawer's notice cards and a producer's Source standing with its Used-by list.
 *
 * Three steps, so that no request and no pickup ever waits on git while holding a database:
 *
 *  1. `gatherStanding` reads, synchronously, the edges (`contract` and `may-affect`), every
 *     verdict on them and each source's producer, across the workspaces this computer has.
 *  2. `loadRevisions` reads, asynchronously, what each source's repository holds now and how
 *     each recorded revision compares with it. Every git read goes through the shared source
 *     cache, so a warm read spawns nothing. A pin recorded at checkout without a revision is
 *     evaluated read-only at `pinResolutionAt`; `resolveStandingPins` records it when writable.
 *  3. `evaluateStanding` is pure: the words, the pills, the cards and the rows.
 *
 * Callers that cannot wait (the attention list, which `staple attention` and the MCP tool run
 * synchronously) read the revisions the last load in this process saw (`memoryBook`). Ticket
 * outcome and manual sources need no git and are always exact.
 *
 * The UI vocabulary is DESIGN-SPEC.md §3 and §8: it never says pin, consumer or drift.
 */
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { milestoneCoordination } from "../cloud/coordination.js";
import { stmt } from "../db.js";
import { withHub, type PeerReaders } from "../hub-read.js";
import type { CriterionMarkValue, RevisionSnapshot } from "../milestone-goal.js";
import { heldMarks, metCheckpointRevisions } from "../milestone-marks.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { sourceResolver, type SourceRepo } from "../source-repositories.js";
import {
  releases, resolveHistoricalRevision, revisionAt, sourceHistory, ticketReader, ticketRevisions,
  type GitSource, type RevisionEntry, type SourceRevision as GitReading,
} from "../source-revisions.js";
import {
  currentPins, hasRevision, listVerdicts, pinResolutionAt, resolvePendingPins, settleAwaitingAgreement,
  type SourceRevision as Revision, type SourceVerdict, type VerdictSource,
} from "../source-verdicts.js";
import { producerFacts, type ProducerFact, type SourceDefinition } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import { changedFilesBetween, narrowFiles } from "./source-change.js";
import { readRegistered } from "../workspace-tickets.js";

// ------------------------------------------------------------------ vocabulary

/** The state of one edge's revision pill (DESIGN-SPEC §3.2). */
export type PillState = "current" | "follow_up" | "behind" | "may_be_behind" | "not_tracked_here" | "unknown";
/** `hollow` is the amber ring of May be behind: worth knowing, never a decision. */
export type Tone = "good" | "warn" | "bad" | "neutral" | "hollow";

/** One readiness cell, or a compatibility or verification verdict: `Behind · at r1, source r2`. */
export interface Verdict {
  verdict: string;
  detail: string | null;
  tone: Tone;
  /** The verdict and its figure as one line, as the phone strip and a tooltip read it. */
  text: string;
}

export const verdictOf = (word: string, tone: Tone, detail: string | null = null): Verdict =>
  ({ verdict: word, detail, tone, text: detail ? `${word} · ${detail}` : word });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `Dec 8`, in UTC so every computer reads the same day. */
export function dayOf(iso: string | null | undefined): string | null {
  const at = iso ? new Date(iso) : null;
  return at && Number.isFinite(at.getTime()) ? `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}` : null;
}

/** `2h 28m`, `40m`, `3d 2h`. */
function heldFor(from: string | null, now: number): string | null {
  const start = from ? Date.parse(from) : NaN;
  if (!Number.isFinite(start)) return null;
  const minutes = Math.max(0, Math.floor((now - start) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
}

/** `A`, `A and B`, `A, B and C`. */
export function listWords(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The last segment of a repository name: `github.com/vitness/fds` reads `fds`. */
const repoShort = (repository: string | null | undefined) => repository?.split("/").filter(Boolean).at(-1) ?? "source";

/** How a recorded revision reads: the tag, else `rN`, else the short commit. */
export function revisionLabel(revision: Partial<Revision> | null | undefined): string | null {
  if (!revision) return null;
  if (revision.tag) return revision.tag;
  if (revision.number !== null && revision.number !== undefined) return "r" + revision.number;
  if (revision.commit) return revision.commit.slice(0, 7);
  if (revision.digest) return revision.digest.slice(0, 7);
  return null;
}

/**
 * A source revision's identity in a key: one Inbox row per source revision. A path source's
 * revision is its number and content, so a commit outside its paths keeps the same row.
 */
export function revisionKey(revision: Partial<Revision> | null | undefined): string {
  if (!revision) return "none";
  if (revision.tag) return revision.tag;
  if (revision.number !== null && revision.number !== undefined) return "r" + revision.number + (revision.digest ? ":" + revision.digest.slice(0, 12) : "");
  return revision.digest ?? revision.commit ?? "none";
}

/** A recorded revision exactly, for the comparison cache. */
const recordedKey = (revision: Partial<Revision>) => [revision.commit, revision.digest, revision.number, revision.tag].map(part => part ?? "").join("|");

// ------------------------------------------------------------------ gathered facts

type Producer = ProducerFact;

/** A ticket as standing reads it, from its own workspace. `workspace` null: not on this computer. */
export interface TicketFact {
  workspace: string | null;
  repositoryId: string;
  issueId: string;
  identifier: string;
  title: string | null;
  status: string | null;
  category: string | null;
  kind: string | null;
  claimedBy: string | null;
  checkoutAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
}

export interface SourceNode {
  /** `<repositoryId>/<issueId>`. */
  key: string;
  ref: VerdictSource;
  /** Null when the producer's workspace is not on this computer. */
  ticket: TicketFact | null;
  fact: Producer | null;
  /** A ticket-outcome or manual source's revisions, read with its ticket: no git. */
  ticketReading: GitReading | null;
}

export interface EdgeNode {
  consumer: TicketFact;
  sourceKey: string;
  followUp?: EdgeNode;
  watches: string[];
  type: "contract" | "may-affect";
  /** Every verdict on this edge, in log order. */
  verdicts: SourceVerdict[];
}

/** A checkpoint a ticket is verified with, with the mark it carries. */
export interface CheckpointFact {
  workspace: string;
  milestoneId: string;
  milestone: string;
  position: number;
  text: string;
  met: boolean;
  markedAt: string | null;
  revisions: RevisionSnapshot[];
}

export interface StandingInput {
  /** This workspace's repository id. */
  own: string | null;
  sources: Map<string, SourceNode>;
  edges: EdgeNode[];
  /** Checkpoints keyed by `<repositoryId>/<issueId>` of the ticket verified with them. */
  checkpoints: Map<string, CheckpointFact[]>;
  /** Revisions checkpoints were judged against: each is compared with its source now. */
  snapshots: RevisionSnapshot[];
  /** A workspace the hub lists could not be read: a count is never shown as if whole. */
  incomplete: boolean;
}

export const ticketKey = (ref: { repositoryId: string; issueId: string }) => `${ref.repositoryId}/${ref.issueId}`;

const TICKETS = `SELECT i.id AS issueId, i.identifier, i.title, i.status, i.kind, s.category, i.checkout_agent AS claimedBy,
  i.checkout_at AS checkoutAt, i.started_at AS startedAt, i.completed_at AS completedAt, i.cancelled_at AS cancelledAt
  FROM issues i LEFT JOIN workspace_statuses s ON s.id = i.status WHERE i.id IN (SELECT value FROM json_each(?))`;

function readTickets(db: DatabaseSync, slug: string, repositoryId: string, ids: readonly string[]): Map<string, TicketFact> {
  if (!ids.length) return new Map();
  const rows = stmt(db, TICKETS).all(JSON.stringify([...new Set(ids)])) as Array<Omit<TicketFact, "workspace" | "repositoryId">>;
  return new Map(rows.map(row => [row.issueId, { ...row, workspace: slug, repositoryId }]));
}

type RawEdge = { scope: string | null; type: EdgeNode["type"]; consumer: string; repositoryId: string | null; issueId: string; identifier: string };

/** The pinned edges a workspace holds, for some consumers or all of them. Edges belong to consumers. */
function readEdges(db: DatabaseSync, ids: readonly string[] | null): RawEdge[] {
  const only = (column: string) => ids ? ` AND ${column} IN (SELECT value FROM json_each(?))` : "";
  const args = ids ? [JSON.stringify(ids), JSON.stringify(ids)] : [];
  // A registered peer may still be read-only on the previous schema.
  const localScope = stmt(db, "SELECT 1 FROM pragma_table_info('relations') WHERE name='scope'").get() ? "r.scope" : "NULL";
  return stmt(db, `SELECT r.type, r.blocked_id AS consumer, NULL AS repositoryId, r.blocker_id AS issueId, i.identifier, ${localScope} AS scope
      FROM relations r JOIN issues i ON i.id = r.blocker_id WHERE r.type IN ('contract', 'may-affect')${only("r.blocked_id")}
    UNION ALL SELECT type, local_issue_id, other_repository_id, other_issue_id, other_identifier, scope
      FROM foreign_relations WHERE type IN ('contract', 'may-affect')${only("local_issue_id")}
    ORDER BY 2, 5`).all(...args) as RawEdge[];
}

/** The consumers, in one workspace, of any of the given producers. */
function readUsers(db: DatabaseSync, repositoryId: string, producers: readonly VerdictSource[]): string[] {
  const local = producers.filter(p => p.repositoryId === repositoryId).map(p => p.issueId);
  const foreign = producers.filter(p => p.repositoryId !== repositoryId).map(p => [p.repositoryId, p.issueId]);
  const rows = stmt(db, `SELECT blocked_id AS id FROM relations WHERE type IN ('contract', 'may-affect')
      AND blocker_id IN (SELECT value FROM json_each(?))
    UNION SELECT local_issue_id FROM foreign_relations WHERE type IN ('contract', 'may-affect')
      AND (other_repository_id, other_issue_id) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`)
    .all(JSON.stringify(local), JSON.stringify(foreign)) as Array<{ id: string }>;
  return rows.map(row => row.id);
}

function readCheckpoints(db: DatabaseSync, slug: string, tickets: readonly { repositoryId: string; issueId: string }[]) {
  if (!tickets.length) return [];
  const rows = stmt(db, `SELECT l.milestone_id AS milestoneId, m.identifier AS milestone, l.position, l.criterion_text AS text,
      l.repository_id AS repositoryId, l.issue_id AS issueId FROM milestone_checkpoint_links l JOIN issues m ON m.id = l.milestone_id
    WHERE (l.repository_id, l.issue_id) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`)
    .all(JSON.stringify(tickets.map(t => [t.repositoryId, t.issueId]))) as Array<{
      milestoneId: string; milestone: string; position: number; text: string; repositoryId: string; issueId: string;
    }>;
  const marks = new Map<string, Map<number, CriterionMarkValue>>();
  return rows.map(row => {
    if (!marks.has(row.milestoneId)) marks.set(row.milestoneId, heldMarks(db, row.milestoneId));
    const mark = [...marks.get(row.milestoneId)!.values()].find(value => value.criterion === row.text) ?? null;
    return { key: ticketKey(row), fact: {
      workspace: slug, milestoneId: row.milestoneId, milestone: row.milestone, position: row.position, text: row.text,
      met: mark?.verdict === "met", markedAt: mark?.markedAt ?? null, revisions: mark?.revisions ?? [],
    } satisfies CheckpointFact };
  });
}

/** One read of each workspace: the local store, or a registered peer through the hub. */
interface Peers {
  own: string | null;
  /** Null: the repository is not registered on this computer or could not be read. */
  read<T>(repositoryId: string, fn: (db: DatabaseSync, slug: string) => T): T | null;
  /** Every other registered repository. */
  others(): string[];
}

function withPeers<T>(store: Pick<WorkspaceStore, "db" | "slug">, options: StandingOptions, fn: (peers: Peers) => T): T {
  const own = readStoredRepositoryId(store.db);
  const home = options.home ?? stapleHome();
  const make = (hub: DatabaseSync | null): Peers => ({
    own,
    read: (repositoryId, read) => {
      if (repositoryId === own) return read(store.db, store.slug);
      if (!hub) return null;
      try {
        return readRegistered(hub, "repository_id", repositoryId, (db, row) => read(db, row.slug), { openByPath: options.openByPath, home });
      } catch { return null; }
    },
    others: () => hub && own ? (stmt(hub, "SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id IS NOT NULL AND repository_id <> ? ORDER BY id")
      .all(own) as Array<{ id: string }>).map(row => row.id) : [],
  });
  // `withHub` answers its empty value for any failure inside it. A failure in `fn` is a bug, not a missing hub.
  let ran = false;
  let failure: { error: unknown } | null = null;
  let result: T | undefined;
  withHub(home, undefined, hub => {
    ran = true;
    try { result = fn(make(hub)); } catch (error) { failure = { error }; }
  }, options.borrowedHub);
  if (failure) throw (failure as { error: unknown }).error;
  return ran ? result as T : fn(make(null));
}

export interface StandingOptions extends PeerReaders {
  home?: string;
  /** The instant `Running · 2h 28m` is measured to. */
  now?: number;
}

export interface StandingRequest {
  /** Consumers whose edges to read, or every edge in the local workspace. */
  consumers?: Array<{ repositoryId: string; issueId: string }> | "local";
  /** Tickets linked to checkpoints can belong to peers even when gathering all local edges. */
  extraConsumers?: Array<{ repositoryId: string; issueId: string }>;
  /** Producers whose users, across every workspace, to read with their edges. */
  producers?: VerdictSource[];
  /** Tickets whose verified-with checkpoints to read, in every workspace. */
  checkpoints?: Array<{ repositoryId: string; issueId: string }>;
  /** Revisions marks were judged against (`milestone criterion --revision`), to compare with their sources. */
  snapshots?: RevisionSnapshot[];
}

/** Step 1: the edges, verdicts, producers and checkpoints a read needs. Synchronous, no git. */
export function gatherStanding(store: Pick<WorkspaceStore, "db" | "slug">, request: StandingRequest, options: StandingOptions = {}): StandingInput {
  return withPeers(store, options, peers => {
    const input: StandingInput = { own: peers.own, sources: new Map(), edges: [], checkpoints: new Map(), snapshots: [...request.snapshots ?? []], incomplete: false };
    const consumersByRepo = new Map<string, Set<string>>();
    const want = (repositoryId: string, issueId: string) => {
      const set = consumersByRepo.get(repositoryId) ?? new Set<string>();
      set.add(issueId);
      consumersByRepo.set(repositoryId, set);
    };
    const all = request.consumers === "local";
    if (Array.isArray(request.consumers)) for (const ref of request.consumers) want(ref.repositoryId, ref.issueId);
    for (const ref of request.extraConsumers ?? []) want(ref.repositoryId, ref.issueId);
    const producers = request.producers ?? [];
    const repos = producers.length || request.checkpoints?.length ? [...new Set([...(peers.own ? [peers.own] : []), ...peers.others()])] : [];
    if (producers.length) {
      for (const repositoryId of repos) {
        const users = peers.read(repositoryId, db => readUsers(db, repositoryId, producers));
        if (users === null) { input.incomplete = true; continue; }
        for (const id of users) want(repositoryId, id);
      }
    }
    if (request.checkpoints?.length) {
      for (const repositoryId of repos) {
        const rows = peers.read(repositoryId, (db, slug) => readCheckpoints(db, slug, request.checkpoints!));
        for (const row of rows ?? []) {
          const list = input.checkpoints.get(row.key) ?? [];
          list.push(row.fact);
          input.checkpoints.set(row.key, list);
          input.snapshots.push(...row.fact.revisions);
        }
      }
    }
    const read = (repositoryId: string, ids: readonly string[] | null) => peers.read(repositoryId, (db, slug) => {
      const raw = readEdges(db, ids);
      if (!raw.length) return [];
      const consumerIds = new Set(raw.map(edge => edge.consumer));
      const log = listVerdicts(db, { consumerIssueIds: [...consumerIds] });
      const extra = [...new Set(log.flatMap(v => v.followUpIssueId && !consumerIds.has(v.followUpIssueId) ? [v.followUpIssueId] : []))];
      if (extra.length) log.push(...listVerdicts(db, { consumerIssueIds: extra }));
      const followEdges = extra.length ? [...raw, ...readEdges(db, extra)] : raw;
      const tickets = readTickets(db, slug, repositoryId, [...consumerIds, ...extra]);
      const verdicts = new Map<string, SourceVerdict[]>();
      for (const verdict of log) {
        const key = `${verdict.consumerIssueId}\n${verdict.sourceRepositoryId}/${verdict.sourceIssueId}`;
        const list = verdicts.get(key) ?? [];
        list.push(verdict);
        verdicts.set(key, list);
      }
      return raw.flatMap(edge => {
        const consumer = tickets.get(edge.consumer);
        if (!consumer || consumer.kind === "idea") return [];
        const source = { repositoryId: edge.repositoryId ?? repositoryId, issueId: edge.issueId, identifier: edge.identifier };
        const sourceKey = ticketKey(source);
        const watches: string[] = edge.scope ? JSON.parse(edge.scope) : [];
        const onSource = (ticket: TicketFact) => verdicts.get(`${ticket.issueId}\n${sourceKey}`) ?? [];
        const node: EdgeNode = { consumer, sourceKey, type: edge.type, watches, verdicts: onSource(consumer) };
        const target = baselineOf(node.verdicts).followUp?.followUpIssueId;
        const follow = target && tickets.get(target);
        if (follow && follow !== consumer) {
          // Read one hop only. A chain or cycle cannot manufacture verification.
          const linked = followEdges.find(row => row.consumer === target && row.repositoryId === edge.repositoryId && row.issueId === edge.issueId);
          node.followUp = { consumer: follow, sourceKey, type: linked?.type ?? edge.type,
            watches: linked?.scope ? JSON.parse(linked.scope) : [], verdicts: onSource(follow) };
        }
        return [{ node, source }];
      });
    });
    const sources = new Map<string, VerdictSource>([
      ...input.snapshots.map(snap => ({ repositoryId: snap.sourceRepositoryId, issueId: snap.sourceIssueId, identifier: snap.sourceIdentifier })),
      ...producers,
    ].map(p => [ticketKey(p), p]));
    const seen = new Set<string>();
    const take = (rows: ReturnType<typeof read>) => {
      for (const { node, source } of rows ?? []) {
        const key = `${ticketKey(node.consumer)}>${node.sourceKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        input.edges.push(node);
        if (!sources.has(node.sourceKey)) sources.set(node.sourceKey, source);
      }
    };
    if (all && peers.own) take(read(peers.own, null));
    for (const [repositoryId, ids] of consumersByRepo) {
      if (all && repositoryId === peers.own) continue;
      const rows = read(repositoryId, [...ids]);
      if (rows === null) input.incomplete = true;
      take(rows);
    }
    const byRepo = new Map<string, VerdictSource[]>();
    for (const source of sources.values()) {
      const list = byRepo.get(source.repositoryId) ?? [];
      list.push(source);
      byRepo.set(source.repositoryId, list);
    }
    for (const [repositoryId, list] of byRepo) {
      const read = peers.read(repositoryId, (db, slug) => {
        const ids = list.map(s => s.issueId);
        const tickets = readTickets(db, slug, repositoryId, ids);
        const facts = producerFacts(db, ids);
        const ticketItems: Array<{ id: string; kind: "manual" | "outcome"; source?: NonNullable<ProducerFact["source"]> | null }> = [];
        for (const ref of list) {
          const fact = facts.get(ref.issueId) ?? null;
          const definition = fact?.source?.definition;
          if (definition && !("repository" in definition)) {
            ticketItems.push({ id: ref.issueId, kind: definition.kind, source: fact?.source ?? null });
          }
        }
        const readings = ticketItems.length ? ticketRevisions(ticketReader(db), ticketItems) : new Map<string, GitReading>();
        const nodes = new Map<string, SourceNode>();
        for (const ref of list) {
          const key = ticketKey(ref);
          const fact = facts.get(ref.issueId) ?? null;
          const ticketReading = readings.get(ref.issueId) ?? null;
          const ticket = tickets.get(ref.issueId) ?? null;
          nodes.set(key, { key, ref: { ...ref, identifier: ticket?.identifier ?? ref.identifier }, ticket, fact, ticketReading });
        }
        return nodes;
      });
      for (const ref of list) {
        const key = ticketKey(ref);
        input.sources.set(key, read?.get(key) ?? { key, ref, ticket: null, fact: null, ticketReading: null });
      }
    }
    return input;
  });
}

// ------------------------------------------------------------------ revisions

/** A source's revision as this computer reads it. */
export interface RevisionPoint extends Revision {
  label: string;
  /** When it arrived: merged, tagged, raised or done. Null when the clone cannot say. */
  at: string | null;
}

export interface SourceNow {
  /** `none`: the producer declares no source yet. `unread`: no load in this process saw it. */
  state: "current" | "may_be_behind" | "not_tracked_here" | "unknown" | "none" | "unread";
  revision: RevisionPoint | null;
  /** Unreleased changes past the newest release, on a tag source. */
  draftCommit?: string;
  draft: { count: number; label: string; newestAt: string | null } | null;
  lastFetchAt: string | null;
  message: string | null;
  /** Newest first. */
  history: Array<RevisionEntry & { label: string }>;
  /** A tag source's releases, newest first: the order a tag-only record is placed by. */
  tags?: string[];
}

/** What step 2 read: each source's revision now, and each recorded revision compared with it. */
export interface RevisionBook {
  repos: Map<string, SourceRepo>;
  narrowed: Map<string, Narrowed>;
  now: Map<string, SourceNow>;
  compared: Map<string, GitReading>;
  resolved: Map<string, Revision | null>;
}

const definitionOf = (node: SourceNode): SourceDefinition | null => node.fact?.source?.definition ?? null;
const gitDefinition = (node: SourceNode): GitSource | null => {
  const definition = definitionOf(node);
  return definition && "repository" in definition ? definition : null;
};
/** A source and its definition's version: a redefined source is read afresh. */
const bookKey = (node: SourceNode) => `${node.key}#${node.fact?.source?.version ?? "none"}`;
const asPin = (revision: Revision) => ({ commit: revision.commit, digest: revision.digest, number: revision.number, tag: revision.tag });

const MEMORY_LIMIT = 4096;
const memory: RevisionBook = { repos: new Map(), narrowed: new Map(), now: new Map(), compared: new Map(), resolved: new Map() };
function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MEMORY_LIMIT) map.delete(map.keys().next().value!);
}

/** The revisions the last load in this process read: what a synchronous caller evaluates with. */
export function memoryBook(): RevisionBook {
  return memory;
}

/** Forget what this process read (tests). */
export function forgetRevisions(): void {
  memory.narrowed.clear();
  memory.now.clear();
  memory.compared.clear();
  memory.resolved.clear();
}

function draftOf(definition: Extract<GitSource, { kind: "tags" }>, reading: GitReading): SourceNow["draft"] {
  if (reading.state !== "may_be_behind") return null;
  if (!reading.tag) return { count: reading.draftCount ?? 0, label: "No release yet", newestAt: reading.newestDraftAt ?? null };
  if (!reading.draftCount) return null;
  const label = definition.nextRelease ? `${definition.nextRelease} draft` : `${reading.tag ?? reading.label} +${reading.draftCount}`;
  return { count: reading.draftCount, label, newestAt: reading.newestDraftAt ?? null };
}

function ticketNow(node: SourceNode): SourceNow {
  const reading = node.ticketReading;
  const history = [...reading?.history ?? []].reverse().map(entry => ({ ...entry, label: "r" + entry.number }));
  const number = reading?.number ?? null;
  return {
    state: "current", draft: null, lastFetchAt: null, message: number ? null : "no revision yet", history,
    revision: number ? { label: "r" + number, number, commit: history[0]?.commit ?? null, digest: null, tag: null, at: reading?.newestAt ?? null } : null,
  };
}

/** What the source holds now: from the book for a repository, from the ticket otherwise. */
function nowOf(node: SourceNode, book: RevisionBook): SourceNow {
  const definition = definitionOf(node);
  if (!definition) return { state: "none", revision: null, draft: null, lastFetchAt: null, message: null, history: [] };
  if (!("repository" in definition)) return ticketNow(node);
  return book.now.get(bookKey(node)) ?? { state: "unread", revision: null, draft: null, lastFetchAt: null, message: null, history: [] };
}

type Baseline = {
  /** The verdict the edge is measured from: the newest answer if newer than the pin, else the pin. */
  verdict: SourceVerdict | null;
  basis: "verify" | "not_affected" | "follow_up" | "pin" | null;
  /** The newest verification still standing. */
  verify: SourceVerdict | null;
  pin: SourceVerdict | null;
  followUp: SourceVerdict | null;
};

/** The edge's verdicts with withdrawals applied. */
export function baselineOf(verdicts: readonly SourceVerdict[]): Baseline {
  const withdrawn = new Set(verdicts.filter(v => v.kind === "withdraw").map(v => v.supersedes));
  const live = verdicts.filter(v => !withdrawn.has(v.id) && v.kind !== "withdraw" && v.kind !== "assessing");
  const pins = live.filter(v => v.kind === "pin");
  const superseded = new Set(pins.map(pin => pin.supersedes));
  const pin = pins.filter(p => !superseded.has(p.id)).at(-1) ?? null;
  const answer = live.filter(v => (v.kind === "verify" || v.kind === "not_affected") && hasRevision(v)).at(-1) ?? null;
  const verify = live.filter(v => v.kind === "verify").at(-1) ?? null;
  const verdict = answer && (!pin || answer.at >= pin.at) ? answer : pin;
  // A follow-up assigns work. Only a pin or an answer advances the comparison base.
  const last = live.at(-1);
  const followUp = last?.kind === "follow_up" ? last : null;
  return { verdict, basis: verdict ? (verdict.kind as Baseline["basis"]) : null, verify, pin, followUp };
}

const agreedAt = (node: SourceNode) => node.fact?.source?.agreement?.at ?? null;
const resolvedKey = (node: SourceNode, at: string) => `${bookKey(node)}\n${at}`;
const comparedKey = (node: SourceNode, revision: Partial<Revision>) => `${bookKey(node)}\n${recordedKey(revision)}`;

/** A pin without a revision, read at the instant it resolves at. Pure for ticket sources. */
function pendingRevision(node: SourceNode, pin: SourceVerdict, book: RevisionBook): Revision | null | undefined {
  const at = pinResolutionAt(pin, agreedAt(node));
  if (at === null) return null;
  if (!gitDefinition(node)) {
    const count = (node.ticketReading?.history ?? []).filter(entry => Date.parse(entry.at) <= Date.parse(at)).length;
    return count ? { commit: null, digest: null, number: count, tag: null } : null;
  }
  return book.resolved.get(resolvedKey(node, at));
}

/**
 * Step 2: read every source's repository and compare each recorded revision with it. Every
 * git read goes through the shared source cache; the results are also remembered for
 * synchronous callers in this process.
 */
export async function loadRevisions(input: StandingInput): Promise<RevisionBook> {
  const book: RevisionBook = { repos: new Map(), narrowed: new Map(), now: new Map(), compared: new Map(), resolved: new Map() };
  let resolve: ReturnType<typeof sourceResolver> | undefined;
  const repos = new Map<string, Promise<SourceRepo | null>>();
  const repoOf = (definition: GitSource) => {
    const key = JSON.stringify([definition.repository, definition.branch ?? null]);
    if (!repos.has(key)) repos.set(key, (resolve ??= sourceResolver())(definition).catch(() => null));
    return repos.get(key)!;
  };
  const git = [...input.sources.values()].filter(node => gitDefinition(node));
  // History, the current release and every pin comparison must see the same tag list.
  // Re-read it on the next scan, even when no branch moved.
  const tags = new Map<string, ReturnType<typeof releases>>();
  await Promise.all(git.map(async node => {
    const definition = gitDefinition(node)!;
    const repo = await repoOf(definition);
    if (repo) book.repos.set(node.key, repo);
    if (repo && definition.kind === "tags") tags.set(node.key, releases(repo, definition));
    book.now.set(bookKey(node), await readNow(repo, definition, tags.get(node.key)));
  }));
  const compare = async (node: SourceNode, definition: GitSource, revision: Revision) => {
    const repo = await repoOf(definition);
    if (!repo) return;
    const reading = await revisionAt(repo, definition, asPin(revision), tags.get(node.key))
      .catch((): GitReading => ({ state: "unknown", message: "Could not read this revision" }));
    book.compared.set(comparedKey(node, revision), reading);
  };
  const tasks: Array<Promise<void>> = [];
  const asked = new Set<string>();
  const edges = input.edges.flatMap(edge => edge.followUp ? [edge, edge.followUp] : [edge]);
  for (const edge of edges) {
    const node = input.sources.get(edge.sourceKey);
    const definition = node && gitDefinition(node);
    if (!node || !definition) continue;
    const { verdict } = baselineOf(edge.verdicts);
    const revisions: Revision[] = [];
    if (verdict && hasRevision(verdict)) revisions.push(verdict);
    else if (verdict) {
      const at = pinResolutionAt(verdict, agreedAt(node));
      if (at !== null && !asked.has(resolvedKey(node, at))) {
        asked.add(resolvedKey(node, at));
        tasks.push((async () => {
          const repo = await repoOf(definition);
          const found = repo ? await resolveHistoricalRevision(definition, at, repo).catch(() => null) : null;
          book.resolved.set(resolvedKey(node, at), found);
          if (found && hasRevision(found)) await compare(node, definition, found);
        })());
      }
    }
    for (const revision of revisions) {
      if (asked.has(comparedKey(node, revision))) continue;
      asked.add(comparedKey(node, revision));
      tasks.push(compare(node, definition, revision));
    }
  }
  for (const snapshot of input.snapshots) {
    const node = input.sources.get(`${snapshot.sourceRepositoryId}/${snapshot.sourceIssueId}`);
    const definition = node && gitDefinition(node);
    if (!node || !definition || !hasRevision(snapshot) || asked.has(comparedKey(node, snapshot))) continue;
    asked.add(comparedKey(node, snapshot));
    tasks.push(compare(node, definition, snapshot));
  }
  await Promise.all(tasks);
  // Do all Git work here. Synchronous attention and drawer reads only consume
  // comparisons for the exact same source version, baseline, target and watches.
  await Promise.all(edges.map(async edge => {
    const node = input.sources.get(edge.sourceKey);
    const repo = book.repos.get(edge.sourceKey);
    const definition = node && gitDefinition(node);
    if (!node || !repo || !definition || !edge.watches.length) return;
    const evaluated = evaluateEdge(edge, node, book);
    if (evaluated.state !== "behind" && evaluated.state !== "may_be_behind") return;
    const from = evaluated.baseline.revision?.commit;
    const to = evaluated.state === "may_be_behind" ? repo.commit : evaluated.now.revision?.commit;
    if (!from || !to) return;
    const files = await changedFilesBetween(repo.gitDir, from, to, definition.paths).catch(() => null);
    if (!files?.length) return;
    const { matchedCount, totalCount, spared } = narrowFiles(files, edge.watches);
    const key = narrowingKey(node, from, to, edge.watches);
    book.narrowed.set(key, { matched: matchedCount, total: totalCount, spared, watches: edge.watches });
  }));
  for (const [key, value] of book.narrowed) remember(memory.narrowed, key, value);
  for (const [key, value] of book.now) remember(memory.now, key, value);
  for (const [key, value] of book.compared) remember(memory.compared, key, value);
  for (const [key, value] of book.resolved) remember(memory.resolved, key, value);
  return book;
}

async function readNow(repo: SourceRepo | null, definition: GitSource, tags?: ReturnType<typeof releases>): Promise<SourceNow> {
  if (!repo) return { state: "not_tracked_here", revision: null, draft: null, lastFetchAt: null, message: "Not tracked here", history: [] };
  const [reading, history] = await Promise.all([
    revisionAt(repo, definition, undefined, tags),
    sourceHistory(repo, definition, 20, tags).catch(() => []),
  ]);
  if (reading.state === "unknown") {
    return { state: "unknown", revision: null, draft: null, lastFetchAt: reading.lastFetchAt ?? null, message: reading.message ?? null, history };
  }
  const label = reading.label ?? revisionLabel(reading) ?? null;
  const at = definition.kind === "paths" ? reading.newestAt ?? history[0]?.at ?? null
    : history.find(entry => entry.label === reading.tag)?.at ?? null;
  const revision = label && (reading.commit || reading.tag) ? {
    label, at: at || null, commit: reading.commit ?? null, digest: reading.digest ?? null,
    number: reading.number ?? null, tag: reading.tag ?? null,
  } : null;
  return {
    state: reading.state === "may_be_behind" ? "may_be_behind" : "current", revision,
    draft: definition.kind === "tags" ? draftOf(definition, reading) : null,
    lastFetchAt: reading.lastFetchAt ?? repo.lastFetchAt ?? null, message: reading.message ?? null, history,
    ...(definition.kind === "tags" ? { tags: history.map(entry => entry.label), draftCommit: repo.commit } : {}),
  };
}

// ------------------------------------------------------------------ evaluation

export interface Pill {
  state: PillState;
  /** `r2`, `r1 → r2`, `v1.20 → v1.21 draft`, `not tracked here`. */
  text: string;
}

export interface Narrowed {
  matched: number;
  total: number;
  spared: boolean;
  watches: string[];
}

const narrowingKey = (node: SourceNode, from: string, to: string, watches: string[]) =>
  JSON.stringify([bookKey(node), from, to, watches]);

export interface EdgeStanding {
  consumer: TicketFact;
  source: SourceNode;
  type: EdgeNode["type"];
  watches: string[];
  narrowed?: Narrowed;
  followUpRef?: string;
  verifiedVia?: string;
  state: PillState;
  /** What the edge is measured from, as a label (`r1`), and how it was recorded. */
  baseline: { basis: Baseline["basis"]; label: string | null; at: string | null; assumed: boolean; revision: Revision | null };
  now: SourceNow;
  /** The revision its newest standing verification was at, and when. */
  verifiedAt: string | null;
  verifiedOn: string | null;
  pill: Pill;
  compatibility: Verdict;
  verification: Verdict;
  /** Why this ticket is current despite a different recorded revision. */
  hint: string | null;
  /** Built against an agreed source whose ticket is not done. */
  speculative: boolean;
  /** The producer's workspace is not on this computer. */
  workspaceAbsent: boolean;
  /** The source's revision is not read yet in this process (a synchronous caller, cold). */
  unread: boolean;
}

const DONE = (category: string | null) => category === "done";
const CANCELLED = (category: string | null) => category === "cancelled";
const OPEN = (category: string | null) => !DONE(category) && !CANCELLED(category);

export function sourceName(node: SourceNode): string {
  return definitionOf(node)?.name ?? node.ticket?.title ?? node.ref.identifier;
}

function evaluateEdge(edge: EdgeNode, node: SourceNode, book: RevisionBook): EdgeStanding {
  const now = nowOf(node, book);
  const base = baselineOf(edge.verdicts);
  const definition = definitionOf(node);
  let revision: Revision | null = null;
  let unread = now.state === "unread";
  if (base.verdict && hasRevision(base.verdict)) revision = base.verdict;
  else if (base.verdict) {
    const found = pendingRevision(node, base.verdict, book);
    if (found === undefined) unread = true;
    revision = found ?? null;
  }
  const baseLabel = revisionLabel(revision);
  const nowLabel = now.revision?.label ?? null;
  const repository = definition && "repository" in definition ? definition.repository : null;
  let raw: GitReading["state"] | "none" = "current";
  let message: string | null = null;
  const workspaceAbsent = node.ticket === null && node.fact === null;
  if (workspaceAbsent || now.state === "not_tracked_here") raw = "not_tracked_here";
  else if (!definition || now.state === "none") raw = "none";
  else if (now.state === "unknown") { raw = "unknown"; message = now.message; }
  else if (now.state === "unread") raw = "current";
  else if (!("repository" in definition)) {
    const delta = (now.revision?.number ?? 0) - (revision?.number ?? now.revision?.number ?? 0);
    raw = !now.revision || !revision ? "current" : delta > 0 ? "behind" : delta < 0 ? "ahead" : "current";
  } else if (!revision) raw = now.state;
  else if (definition.kind === "paths" && !revision.commit && revision.number != null && now.revision?.number != null) {
    raw = revision.number < now.revision.number ? "behind" : revision.number > now.revision.number ? "ahead" : "current";
  } else if (definition.kind === "tags" && revision.tag && !revision.commit) {
    const index = now.tags?.indexOf(revision.tag) ?? -1;
    raw = index > 0 ? "behind" : index < 0 ? "ahead" : now.state;
  } else {
    const compared = book.compared.get(comparedKey(node, revision));
    if (!compared) { unread = true; raw = now.state; }
    else { raw = compared.state; message = compared.message ?? null; }
  }
  // A failed or cancelled follow-up with no earlier pin still needs an answer.
  if (!revision && base.followUp && now.revision) raw = "behind";
  const cancelled = CANCELLED(edge.consumer.category);
  let state: PillState = raw === "none" || raw === "ahead" ? "current" : raw;
  if (state === "behind" && cancelled) state = "current";
  const ahead = raw === "ahead";
  const target = state === "may_be_behind" ? now.draftCommit : now.revision?.commit;
  const narrowed = (state === "behind" || state === "may_be_behind") && revision?.commit && target && edge.watches.length
    ? book.narrowed.get(narrowingKey(node, revision.commit, target, edge.watches)) : undefined;
  const label = state === "may_be_behind" ? now.draft?.label : nowLabel;
  if (narrowed?.spared) state = "current";
  const hint = narrowed?.spared ? `${label} changed nothing it watches` : ahead && baseLabel
    ? `${base.basis === "pin" ? "Started" : "Verified"} at ${baseLabel} on another computer. ${repoShort(repository)} here is at ${nowLabel ?? "an older revision"}.`
    : null;
  const draft = now.draft;
  const pill: Pill = state === "behind" ? { state, text: `${baseLabel ?? "?"} → ${nowLabel}` }
    : state === "may_be_behind" ? { state, text: draft?.label === "No release yet" ? "no release yet" : `${baseLabel ?? nowLabel ?? "none"} → ${draft?.label ?? "draft"}` }
    : state === "not_tracked_here" ? { state, text: "not tracked here" }
    : state === "unknown" ? { state, text: baseLabel ? `${baseLabel} → ?` : "unknown" }
    : { state, text: (ahead ? baseLabel : nowLabel) ?? "no revision yet" };
  const unknownWhy = message && /not in /.test(message) ? `its recorded revision is not in ${repoShort(repository)}` : message ?? "Could not read this revision";
  const compatibility = raw === "none" ? verdictOf(edge.type === "contract" ? "Not agreed" : "None", "neutral")
    : state === "behind" ? verdictOf("Behind", "warn", baseLabel ? `at ${baseLabel}, source ${nowLabel}` : `source ${nowLabel}`)
    : state === "may_be_behind" ? verdictOf("May be behind", "hollow", draft?.label ?? nowLabel)
    : state === "not_tracked_here" ? verdictOf("Not tracked here", "neutral")
    : state === "unknown" ? verdictOf("Unknown", "neutral", unknownWhy)
    : verdictOf("Current", "good", (ahead ? baseLabel : nowLabel) ?? "no revision yet");
  const verifyLabel = revisionLabel(base.verify);
  const verification = !base.verify ? verdictOf("Not verified", "neutral")
    : state === "behind" ? verdictOf("Re-verify", "warn", `verified at ${verifyLabel}`)
    : verdictOf("Verified", "good", verifyLabel);
  const agreed = node.fact?.state === "agreed";
  const speculative = edge.type === "contract" && agreed && !!node.ticket && OPEN(node.ticket.category) && OPEN(edge.consumer.category);
  const result: EdgeStanding = {
    consumer: edge.consumer, source: node, type: edge.type, watches: edge.watches, state, now, pill, compatibility, verification, hint,
    ...(narrowed && { narrowed }),
    baseline: { basis: base.basis, label: baseLabel, at: base.verdict?.at ?? null, assumed: !!base.pin?.assumed, revision },
    verifiedAt: verifyLabel, verifiedOn: base.verify?.at ?? null, speculative, workspaceAbsent, unread,
  };
  const follow = edge.followUp;
  if (!follow || !base.followUp || cancelled || !now.revision || !nowLabel || narrowed?.spared) return result;
  const ref = follow.consumer.identifier;
  const assigned = base.followUp;
  const sameTarget = !hasRevision(assigned) || (assigned.tag ? assigned.tag === now.revision.tag
    : assigned.number != null ? assigned.number === now.revision.number : assigned.commit === now.revision.commit);
  if (OPEN(follow.consumer.category) && sameTarget) {
    return { ...result, state: "follow_up", followUpRef: ref, pill: { state: "follow_up", text: `follow-up ${ref}` },
      compatibility: verdictOf("Behind", "warn", `follow-up ${ref}`) };
  }
  if (DONE(follow.consumer.category)) {
    const checked = evaluateEdge(follow, node, book);
    const at = checked.baseline.revision;
    const stale = at?.number != null && now.revision.number != null && at.number < now.revision.number;
    if (at && !checked.unread && (!stale || checked.narrowed?.spared) &&
        (checked.state === "current" || checked.state === "may_be_behind")) {
      return { ...result, state: "current", verifiedVia: ref, verifiedAt: nowLabel,
        verifiedOn: checked.verifiedOn ?? follow.consumer.completedAt, pill: { state: "current", text: nowLabel },
        compatibility: verdictOf("Current", "good", nowLabel),
        verification: { ...verdictOf("Verified", "good", `(${nowLabel}) via ${ref}`), text: `Verified (${nowLabel}) via ${ref}` } };
    }
  }
  return result;
}

/** The verdict of a source on its own ticket: `Source · r2, Dec 8`. */
export function sourceVerdict(now: SourceNow): Verdict {
  if (!now.revision) {
    if (now.state === "not_tracked_here") return verdictOf("Source", "neutral", "not tracked here");
    if (now.draft?.label === "No release yet") return verdictOf("Source", "neutral", "no release yet");
    return verdictOf("Source", "neutral", "no revision yet");
  }
  const day = dayOf(now.revision.at);
  return verdictOf("Source", "neutral", day ? `${now.revision.label}, ${day}` : now.revision.label);
}

export interface ConsumerStanding {
  claimedBy: string | null;
  workspace: string | null;
  issueId: string;
  ref: string;
  title: string | null;
  status: string | null;
  category: string | null;
  type: EdgeNode["type"];
  watches: string[];
  narrowed?: Narrowed;
  followUpRef?: string;
  verifiedVia?: string;
  /** The revision it started or was last checked at (`r1`), or null. */
  pin: string | null;
  /** The revision its newest standing verification was at, or null when it never was. */
  verifiedAt: string | null;
  state: PillState;
  pill: Pill;
  compatibility: string;
  speculative: boolean;
  isDone: boolean;
  outside?: boolean;
}

export interface ProducerStanding {
  key: string;
  name: string;
  kind: SourceDefinition["kind"] | null;
  repository: string | null;
  ref: string;
  workspace: string | null;
  title: string | null;
  agreement: Producer["state"] | "unavailable";
  /** The source's revision now (`r2`, `v1.20`), with its day. */
  revision: string | null;
  revisedAt: string | null;
  commit: string | null;
  state: SourceNow["state"];
  verdict: Verdict;
  draft: SourceNow["draft"];
  draftCount: number;
  lastFetchAt: string | null;
  history: Array<{ label: string; at: string | null; commit: string | null; message: string | null; actor: string | null; prNumber: number | null }>;
  usedBy: ConsumerStanding[];
  usedByCount: number;
  sparedCount: number;
  behindCount: number;
  mayBeBehindCount: number;
  currentCount: number;
  incomplete: boolean;
}

/** A drawer notice card (DESIGN-SPEC §4.6 B). The server picks them and their order. */
interface NoticeCard {
  tone: "warn" | "neutral";
  heading: string;
  body: string;
  /** A second line in tertiary, when there is one. */
  note: string | null;
  actions: Array<{ verb: "verify" | "follow_up" | "not_affected" | "open"; label: string }>;
  link: { label: string; verb: "see_changes" } | null;
  revision: { from: string | null; to: string | null } | null;
}

export interface Notice extends NoticeCard {
  narrowed?: Narrowed;
  kind: "behind" | "behind_in_progress" | "agreement_revoked" | "may_be_behind" | "not_tracked_here" | "workspace_absent"
    | "verified_elsewhere" | "speculative";
  source: { key: string; ref: string; workspace: string | null; name: string };
}

/**
 * Another ticket changing the same files. Overlap detection supplies these; standing only orders
 * them. Kept out of `Notice`, whose `source` the drawer reads unconditionally, until it renders them.
 */
export interface OverlapNotice extends NoticeCard {
  kind: "overlap";
  source: null;
  overlap: { ref: string; workspace: string | null; agent: string | null; files: string[] };
}

/** Every notice card the drawer may get. */
export type AnyNotice = Notice | OverlapNotice;

/** The spec's order of notice kinds: what needs a decision first, what is only worth knowing last. */
export const NOTICE_ORDER: readonly AnyNotice["kind"][] = [
  "behind", "behind_in_progress", "agreement_revoked", "overlap", "may_be_behind", "not_tracked_here",
  "workspace_absent", "verified_elsewhere", "speculative",
];

const NOTICE_LIMIT = 3;

export class Standing {
  readonly edges: EdgeStanding[];
  private readonly byConsumer = new Map<string, EdgeStanding[]>();
  private readonly bySource = new Map<string, EdgeStanding[]>();

  constructor(readonly input: StandingInput, readonly book: RevisionBook, readonly options: StandingOptions = {}) {
    this.edges = input.edges.flatMap(edge => {
      const node = input.sources.get(edge.sourceKey);
      return node ? [evaluateEdge(edge, node, book)] : [];
    });
    for (const edge of this.edges) {
      const consumer = ticketKey(edge.consumer);
      const uses = this.byConsumer.get(consumer) ?? [];
      uses.push(edge);
      this.byConsumer.set(consumer, uses);
      const users = this.bySource.get(edge.source.key) ?? [];
      users.push(edge);
      this.bySource.set(edge.source.key, users);
    }
  }

  uses(ticket: { repositoryId: string; issueId: string }): EdgeStanding[] {
    return this.byConsumer.get(ticketKey(ticket)) ?? [];
  }

  users(sourceKey: string): EdgeStanding[] {
    return this.bySource.get(sourceKey) ?? [];
  }

  now(sourceKey: string): SourceNow | null {
    const node = this.input.sources.get(sourceKey);
    return node ? nowOf(node, this.book) : null;
  }

  /** Is this ticket a source: it declares one, or other work has a contract with it. */
  isSource(ticket: { repositoryId: string; issueId: string }): boolean {
    const node = this.input.sources.get(ticketKey(ticket));
    return !!node && (!!definitionOf(node) || this.users(node.key).some(edge => edge.type === "contract"));
  }

  /** A producer's Source standing: its revision now, its history and who uses it. */
  producer(sourceKey: string, work?: ReadonlySet<string>): ProducerStanding | null {
    const node = this.input.sources.get(sourceKey);
    if (!node) return null;
    const now = nowOf(node, this.book);
    const definition = definitionOf(node);
    const users = this.users(sourceKey);
    const usedBy = users.map((edge): ConsumerStanding => ({
      workspace: edge.consumer.workspace, issueId: edge.consumer.issueId, ref: edge.consumer.identifier, title: edge.consumer.title,
      claimedBy: edge.consumer.claimedBy, status: edge.consumer.status, category: edge.consumer.category,
      type: edge.type, watches: edge.watches, pin: edge.baseline.label,
      narrowed: edge.narrowed, followUpRef: edge.followUpRef, verifiedVia: edge.verifiedVia,
      verifiedAt: edge.verifiedAt, state: edge.state, pill: edge.pill, compatibility: edge.compatibility.text,
      speculative: edge.speculative, isDone: DONE(edge.consumer.category),
      ...(work ? { outside: !work.has(ticketKey(edge.consumer)) } : {}),
    }));
    const count = (state: PillState) => users.filter(edge => edge.state === state).length;
    return {
      key: node.key, name: sourceName(node), kind: definition?.kind ?? null,
      repository: definition && "repository" in definition ? definition.repository : null,
      ref: node.ref.identifier, workspace: node.ticket?.workspace ?? null, title: node.ticket?.title ?? null,
      agreement: node.fact?.state ?? "unavailable",
      revision: now.revision?.label ?? null, revisedAt: now.revision?.at ?? null, commit: now.revision?.commit ?? null,
      state: now.state, verdict: sourceVerdict(now), draft: now.draft, draftCount: now.draft?.count ?? 0, lastFetchAt: now.lastFetchAt,
      history: now.history.map(entry => ({ label: entry.label, at: entry.at || null, commit: entry.commit ?? null,
        message: entry.message ?? null, actor: entry.actor ?? null, prNumber: entry.prNumber ?? null })),
      sparedCount: users.filter(edge => edge.narrowed?.spared).length,
      usedBy, usedByCount: users.length, behindCount: count("behind"), mayBeBehindCount: count("may_be_behind"),
      currentCount: count("current"), incomplete: this.input.incomplete || !node.fact,
    };
  }

  /** A ticket's Compatibility across the sources it uses; on a source with none, `Source · r2, Dec 8`. */
  compatibility(ticket: { repositoryId: string; issueId: string }): Verdict {
    const edges = this.uses(ticket).filter(edge => edge.compatibility.verdict !== "None");
    if (!edges.length) {
      const now = this.isSource(ticket) ? this.now(ticketKey(ticket)) : null;
      return now ? sourceVerdict(now) : verdictOf("None", "neutral");
    }
    const rank: PillState[] = ["behind", "follow_up", "unknown", "may_be_behind", "not_tracked_here", "current"];
    for (const state of rank) {
      const found = edges.filter(edge => edge.state === state && edge.compatibility.verdict !== "Not agreed");
      if (found.length) return found[0]!.compatibility;
    }
    return edges[0]!.compatibility;
  }

  /** A ticket's Verification across its sources and the checkpoints it is verified with. */
  verification(ticket: { repositoryId: string; issueId: string }): Verdict {
    // A source this computer cannot read never blocks (DESIGN-SPEC §3.3): it asks for no verification here.
    const edges = this.uses(ticket).filter(edge => edge.compatibility.verdict !== "None" && edge.compatibility.verdict !== "Not agreed"
      && edge.state !== "not_tracked_here");
    const checkpoints = this.checkpoints(ticket);
    if (!edges.length && !checkpoints.length) return verdictOf("Not needed", "neutral");
    const reverify = edges.find(edge => edge.verification.verdict === "Re-verify");
    if (reverify) return reverify.verification;
    const lapsed = checkpoints.find(cp => cp.toReverify);
    if (lapsed) return verdictOf("Re-verify", "warn", `checkpoint ${lapsed.position}`);
    if (edges.length) {
      const verified = edges.filter(edge => edge.verification.verdict === "Verified");
      if (edges.length === 1 && verified[0]?.verifiedVia) return verified[0].verification;
      if (verified.length === edges.length) return verdictOf("Verified", "good", [...new Set(verified.map(edge => edge.verifiedAt))].join(", "));
      return verdictOf("Not verified", "neutral");
    }
    const met = checkpoints.filter(cp => cp.met && !cp.toReverify);
    return met.length === checkpoints.length
      ? verdictOf("Verified", "good", `checkpoint ${met.map(cp => cp.position).join(", ")}`)
      : verdictOf("Not verified", "neutral");
  }

  /** The checkpoints a ticket is verified with, each with whether it is to verify again. */
  checkpoints(ticket: { repositoryId: string; issueId: string }): Array<CheckpointFact & { toReverify: boolean; why: string | null }> {
    return (this.input.checkpoints.get(ticketKey(ticket)) ?? []).map(cp => ({ ...cp, ...this.lapse(cp, this.uses(ticket)) }));
  }

  /**
   * Whether a met checkpoint is to verify again: a revision it was judged against, or a source
   * a ticket verified with it uses, moved (confirmed, not a draft) after it was marked met.
   */
  lapse(mark: { met: boolean; markedAt: string | null; revisions: readonly RevisionSnapshot[] }, edges: readonly EdgeStanding[]): { toReverify: boolean; why: string | null } {
    if (!mark.met) return { toReverify: false, why: null };
    for (const snapshot of mark.revisions) {
      const node = this.input.sources.get(`${snapshot.sourceRepositoryId}/${snapshot.sourceIssueId}`);
      if (!node) continue;
      const moved = this.moved(node, snapshot);
      if (moved) return { toReverify: true, why: `source moved ${moved.from}→${moved.to} after this was met` };
    }
    for (const edge of edges) {
      if (edge.state !== "behind") continue;
      const at = edge.now.revision?.at;
      if (mark.markedAt && at && Date.parse(at) <= Date.parse(mark.markedAt)) continue;
      return { toReverify: true, why: `source moved ${edge.baseline.label}→${edge.now.revision?.label} after this was met` };
    }
    return { toReverify: false, why: null };
  }

  /** Whether a source moved, confirmed, past a recorded revision. */
  private moved(node: SourceNode, revision: Revision): { from: string; to: string } | null {
    const now = nowOf(node, this.book);
    if (!now.revision || !hasRevision(revision)) return null;
    const from = revisionLabel(revision) ?? "?";
    const to = now.revision.label;
    if (!gitDefinition(node)) return (revision.number ?? 0) < (now.revision.number ?? 0) ? { from, to } : null;
    const compared = this.book.compared.get(comparedKey(node, revision));
    return compared?.state === "behind" ? { from, to } : null;
  }

  /** The drawer's notice cards for one ticket, at most three, in the spec's order. `extra` cards (overlaps) take their rank. */
  notices(ticket: { repositoryId: string; issueId: string }): Notice[];
  notices(ticket: { repositoryId: string; issueId: string }, extra: readonly OverlapNotice[]): AnyNotice[];
  notices(ticket: { repositoryId: string; issueId: string }, extra: readonly OverlapNotice[] = []): AnyNotice[] {
    const edges = this.uses(ticket);
    const cards: AnyNotice[] = [];
    const sourceOf = (edge: EdgeStanding) => ({ key: edge.source.key, ref: edge.source.ref.identifier, workspace: edge.source.ticket?.workspace ?? null, name: sourceName(edge.source) });
    const moved = (edge: EdgeStanding) => {
      const day = dayOf(edge.now.revision?.at);
      return `${sourceName(edge.source)} moved to ${edge.now.revision?.label}${day ? ` on ${day}` : ""}.`;
    };
    for (const edge of edges.filter(e => e.state === "behind")) {
      const match = edge.narrowed;
      const note = match ? `${match.matched} of ${match.total} changed files match what it watches: ${match.watches.join(", ")}` : null;
      const revision = { from: edge.baseline.label, to: edge.now.revision?.label ?? null };
      if (DONE(edge.consumer.category)) {
        const verified = edge.baseline.basis === "verify" || edge.baseline.basis === "not_affected";
        const day = dayOf(edge.baseline.at);
        cards.push({
          kind: "behind", tone: "warn", heading: "Behind its source",
          body: edge.baseline.label
            ? `${moved(edge)} This ticket was ${verified ? "verified" : "built"} at ${edge.baseline.label}${day ? ` on ${day}` : ""}. Nothing was reopened.`
            : `${moved(edge)} The follow-up no longer covers this change. Nothing was reopened.`,
          note, ...(match && { narrowed: match }), actions: [
            { verb: "verify", label: `Verify at ${revision.to}` }, { verb: "follow_up", label: "File follow-up" }, { verb: "not_affected", label: "Not affected" },
          ], link: { label: "See what changed", verb: "see_changes" }, source: sourceOf(edge), revision,
        });
      } else {
        const agent = edge.consumer.claimedBy;
        cards.push({
          kind: "behind_in_progress", tone: "warn", heading: "Behind its source",
          body: `${moved(edge)} ${edge.baseline.label ? `This ticket started against ${edge.baseline.label} and is still in progress.` : "This ticket is still in progress."}${agent ? ` ${agent} is told at its next handoff.` : ""}`,
          note, ...(match && { narrowed: match }), actions: [{ verb: "verify", label: `Verify at ${revision.to}` }, { verb: "not_affected", label: "Not affected" }],
          link: { label: "See what changed", verb: "see_changes" }, source: sourceOf(edge), revision,
        });
      }
    }
    for (const edge of edges) {
      const state = edge.source.fact?.state;
      if (edge.type !== "contract" || (state !== "revoked" && state !== "cancelled") || !edge.consumer.claimedBy || !OPEN(edge.consumer.category)) continue;
      const revocation = edge.source.fact?.source?.revocation;
      const body = state === "revoked" && revocation
        ? `${revocation.by} revoked the agreement on ${sourceName(edge.source)}${dayOf(revocation.at) ? ` on ${dayOf(revocation.at)}` : ""}. ${edge.consumer.claimedBy} keeps the claim.`
        : `${edge.source.ref.identifier}, the ticket of ${sourceName(edge.source)}, was cancelled${edge.source.fact?.cancelledAt ? ` on ${dayOf(edge.source.fact.cancelledAt)}` : ""}. ${edge.consumer.claimedBy} keeps the claim.`;
      cards.push({ kind: "agreement_revoked", tone: "warn", heading: "Its contract is no longer agreed", body, note: null,
        actions: [{ verb: "open", label: `Open ${edge.source.ref.identifier}` }], link: null, source: sourceOf(edge), revision: null });
    }
    for (const edge of edges.filter(e => e.state === "may_be_behind")) {
      const definition = definitionOf(edge.source);
      const next = definition?.kind === "tags" && definition.nextRelease ? definition.nextRelease : "the next release";
      const body = edge.now.draft?.label === "No release yet" || !edge.now.revision
        ? `${sourceName(edge.source)} has no release yet. Nothing to decide until one is tagged.`
        : `${sourceName(edge.source)} has unreleased changes past ${edge.now.revision.label}. Nothing to decide until ${next} is tagged.`;
      cards.push({ kind: "may_be_behind", tone: "neutral", heading: "May be behind", body, note: null, actions: [],
        link: { label: "See what changed", verb: "see_changes" }, source: sourceOf(edge), revision: { from: edge.baseline.label ?? edge.now.revision?.label ?? null, to: edge.now.draft?.label ?? null } });
    }
    for (const edge of edges.filter(e => e.state === "not_tracked_here" && !e.workspaceAbsent)) {
      const definition = definitionOf(edge.source);
      const repository = definition && "repository" in definition ? definition.repository : null;
      cards.push({ kind: "not_tracked_here", tone: "neutral", heading: "Not tracked here",
        body: `The ${repoShort(repository)} repository is not on this computer, so Staple cannot tell whether this ticket is current.`,
        note: null, actions: [], link: null, source: sourceOf(edge), revision: null });
    }
    for (const edge of edges.filter(e => e.workspaceAbsent)) {
      cards.push({ kind: "workspace_absent", tone: "neutral", heading: "Waiting on a workspace that is not here",
        body: `${notHere(edge.source.ref.identifier, null)}. Staple cannot read its agreement, so this ticket waits.`,
        note: null, actions: [], link: null, source: sourceOf(edge), revision: null });
    }
    for (const edge of edges.filter(e => e.hint && !e.narrowed?.spared)) {
      const definition = definitionOf(edge.source);
      const repository = definition && "repository" in definition ? definition.repository : null;
      cards.push({ kind: "verified_elsewhere", tone: "neutral", heading: `Verified at ${edge.baseline.label} on another computer`,
        body: `The ${repoShort(repository)} repository on this computer is at ${edge.now.revision?.label ?? "an older revision"}. Nothing is behind.`,
        note: null, actions: [], link: null, source: sourceOf(edge), revision: { from: edge.baseline.label, to: edge.now.revision?.label ?? null } });
    }
    // A card already about the same source says more than Speculative would.
    const named = new Set(cards.map(card => card.source?.key));
    for (const edge of edges.filter(e => e.speculative && !named.has(e.source.key))) {
      const rev = edge.baseline.label ?? edge.now.revision?.label ?? null;
      const name = sourceName(edge.source);
      cards.push({ kind: "speculative", tone: "neutral", heading: "Speculative",
        body: `Built against ${name}${rev ? ` ${rev}` : ""}, which ${edge.source.ref.identifier} has agreed and not finished. `
          + `If ${rev ?? "it"} changes, this ticket is asked to check again.`,
        note: null, actions: [{ verb: "open", label: `Open ${edge.source.ref.identifier}` }], link: null, source: sourceOf(edge),
        revision: rev ? { from: rev, to: null } : null });
    }
    const rank = (notice: AnyNotice) => NOTICE_ORDER.indexOf(notice.kind);
    return [...cards, ...extra].map((notice, index) => ({ notice, index }))
      .sort((a, b) => rank(a.notice) - rank(b.notice) || a.index - b.index)
      .slice(0, NOTICE_LIMIT).map(({ notice }) => notice);
  }

  /** Whether any source this ticket uses is speculative: agreed, its ticket not done. */
  speculative(ticket: { repositoryId: string; issueId: string }): boolean {
    return this.uses(ticket).some(edge => edge.speculative);
  }
}

/** Steps 1 to 3 for an async reader. */
export async function readStanding(store: Pick<WorkspaceStore, "db" | "slug">, request: StandingRequest, options: StandingOptions = {}): Promise<Standing> {
  const input = gatherStanding(store, request, options);
  return new Standing(input, await loadRevisions(input), options);
}

/** Steps 1 and 3 for a synchronous reader: git revisions as this process last read them. */
export function standingFromMemory(store: Pick<WorkspaceStore, "db" | "slug">, request: StandingRequest, options: StandingOptions = {}): Standing {
  return new Standing(gatherStanding(store, request, options), memoryBook(), options);
}

/** Load local edges and the comparisons needed by synchronous milestone and run reads. */
export async function primeStanding(stores: ReadonlyArray<Pick<WorkspaceStore, "db" | "slug">>, options: StandingOptions = {}): Promise<void> {
  await Promise.all(stores.map(async store => {
    try {
      const request: StandingRequest = { consumers: "local" };
      // A read-only workspace may predate checkpoint snapshots.
      if (stmt(store.db, "SELECT 1 FROM pragma_table_info('milestone_criterion_marks') WHERE name = 'revisions'").get()) {
        request.snapshots = metCheckpointRevisions(store.db);
        request.extraConsumers = stmt(store.db, "SELECT DISTINCT repository_id AS repositoryId, issue_id AS issueId FROM milestone_checkpoint_links")
          .all() as Array<{ repositoryId: string; issueId: string }>;
      }
      await loadRevisions(gatherStanding(store, request, options));
    } catch {
      // Priming is best-effort; callers fall back to unread standing rather than failing reads.
    }
  }));
}

// ------------------------------------------------------------------ the ticket's strip

export interface TicketCoordinationFacts {
  execution: "Done" | "Stopped" | "Running" | "Not started";
  dependencies: "Blocked" | "Waiting" | "Clear";
  waitingOn: string[];
  /** Contract holds, with their state: an unavailable producer is a workspace that is not here. */
  holds: Array<{ identifier: string; state: string; workspace: string | null; missingWorkspace?: string | null }>;
}

/** `LIB-4 is in lib, which is not on this computer`, or without the name when the hub has none. */
export function notHere(identifier: string, workspace: string | null | undefined): string {
  return workspace ? `${identifier} is in ${workspace}, which is not on this computer` : `${identifier} is in a workspace that is not on this computer`;
}

/** A Current compatibility on a speculative ticket says so: `Current · r1, speculative`. */
export function speculativeCompatibility(verdict: Verdict, speculative: boolean): Verdict {
  return speculative && verdict.verdict === "Current" ? verdictOf("Current", verdict.tone, verdict.detail ? `${verdict.detail}, speculative` : "speculative") : verdict;
}

export type Readiness = Record<"execution" | "dependencies" | "compatibility" | "integration" | "verification", Verdict>;

/** The five cells of one ticket (DESIGN-SPEC §3.5, §9.8), in their fixed order. */
export function ticketReadiness(
  standing: Standing, ticket: TicketFact, coordination: TicketCoordinationFacts, now = Date.now(),
): Readiness {
  const execution = coordination.execution === "Done" ? verdictOf("Done", "good", dayOf(ticket.completedAt))
    : coordination.execution === "Stopped" ? verdictOf("Stopped", "bad")
    : coordination.execution === "Running"
      ? verdictOf("Running", "neutral", [ticket.claimedBy, heldFor(ticket.checkoutAt ?? ticket.startedAt, now)].filter(Boolean).join(", ") || null)
      : verdictOf("Not started", "neutral");
  const absent = coordination.holds.find(hold => hold.state === "unavailable" && hold.workspace === null);
  const speculative = standing.speculative(ticket);
  const dependencies = coordination.dependencies === "Blocked"
    ? verdictOf("Blocked", "bad", coordination.waitingOn.length ? `on ${listWords(coordination.waitingOn)}` : null)
    : coordination.dependencies === "Waiting"
      ? verdictOf("Waiting", "neutral", absent ? notHere(absent.identifier, absent.missingWorkspace)
        : coordination.waitingOn.length ? `on ${listWords(coordination.waitingOn)}`
        : coordination.holds.length ? `on agreement with ${listWords(coordination.holds.map(hold => hold.identifier))}` : null)
      : verdictOf("Clear", "good", speculative ? "speculative" : null);
  const checkpoints = standing.checkpoints(ticket);
  const open = checkpoints.filter(cp => !cp.met || cp.toReverify);
  const integration = !checkpoints.length ? verdictOf("None", "neutral")
    : open.length ? verdictOf("Open", "neutral", `checkpoint ${open.map(cp => cp.position).join(", ")}`)
    : verdictOf("Met", "good", `checkpoint ${checkpoints.map(cp => cp.position).join(", ")}`);
  return { execution, dependencies, compatibility: speculativeCompatibility(standing.compatibility(ticket), speculative),
    integration, verification: standing.verification(ticket) };
}

/** Whether a ticket's milestone shows Readiness: streams, references or checkpoint links. */
export function inCoordinatedMilestone(db: DatabaseSync, milestoneId: string | null | undefined): boolean {
  if (!milestoneId) return false;
  return Object.keys(milestoneCoordination(db, milestoneId)).length > 0;
}

/** The ticket's recorded verdicts that a person reads: verifications and not-affected answers. */
export function verificationRecords(standing: Standing, ticket: { repositoryId: string; issueId: string }) {
  return standing.input.edges.filter(edge => ticketKey(edge.consumer) === ticketKey(ticket)).flatMap(edge => {
    const node = standing.input.sources.get(edge.sourceKey);
    const withdrawn = new Set(edge.verdicts.filter(v => v.kind === "withdraw").map(v => v.supersedes));
    return edge.verdicts.filter(v => v.kind === "verify" || v.kind === "not_affected" || v.kind === "follow_up").map(v => ({
      id: v.id, kind: v.kind, source: node ? sourceName(node) : v.sourceIdentifier, sourceRef: v.sourceIdentifier,
      revision: revisionLabel(v), commit: v.commit, at: v.at, actor: v.actor, evidence: v.evidence ?? [], reason: v.reason,
      followUpIssueId: v.followUpIssueId, withdrawn: withdrawn.has(v.id),
    }));
  }).sort((a, b) => b.at.localeCompare(a.at));
}

// ------------------------------------------------------------------ writable resolution

/**
 * Record every pending pin of this workspace this computer can read, off the request path:
 * the git read runs outside any transaction, each answer in its own short mutation.
 */
export async function resolveStandingPins(store: WorkspaceStore, actor = "staple", options: StandingOptions = {}) {
  // Include overrides in the same batched producer read. Only agreed sources can settle them.
  const pending = currentPins(store.db).filter(pin => !hasRevision(pin));
  if (!pending.length) return [];
  const input = gatherStanding(store, { consumers: [...new Set(pending.map(pin => pin.consumerIssueId))]
    .map(issueId => ({ repositoryId: readStoredRepositoryId(store.db) ?? "", issueId })) }, options);
  if (pending.some(pin => pin.reason === "awaiting_agreement")) {
    settleAwaitingAgreement(store, actor, source => {
      const node = input.sources.get(ticketKey(source));
      return node?.fact?.state === "agreed" ? agreedAt(node) : null;
    });
  }
  const resolve = sourceResolver();
  return resolvePendingPins(store, async pin => {
    const node = input.sources.get(`${pin.sourceRepositoryId}/${pin.sourceIssueId}`);
    if (!node) return null;
    const at = pinResolutionAt(pin, agreedAt(node));
    if (at === null) return null;
    const definition = gitDefinition(node);
    if (!definition) return pendingRevision(node, pin, memory) ?? null;
    const repo = await resolve(definition).catch(() => null);
    return repo ? resolveHistoricalRevision(definition, at, repo).catch(() => null) : null;
  }, actor);
}
