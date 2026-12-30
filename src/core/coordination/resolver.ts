import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { stmt } from "../db.js";
import type { CrossBlockerDetail } from "../hub.js";
import { openReadOnly, withHub, type PeerReaders } from "../hub-read.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { ticketReader, ticketRevisions } from "../source-revisions.js";
import { listVerdicts, type SourceVerdict } from "../source-verdicts.js";
import { producerFact, producerFacts } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import { RESOLVED_CATEGORIES, RESOLVED_STATUSES, type Issue } from "../types.js";
import { voidedSql } from "../visibility.js";
import { readRegistered } from "../workspace-tickets.js";
import { coordinationGuidanceLines } from "./brief-lines.js";
import { startGateSql } from "./gates.js";
import { baselineOf, revisionLabel } from "./standing.js";

type Producer = NonNullable<ReturnType<typeof producerFact>>;
export interface TicketCoordination {
  execution: "Done" | "Stopped" | "Running" | "Not started";
  dependencies: "Blocked" | "Waiting" | "Clear";
  waitingOn: string[];
  contracts: string[];
  /** Contracts this ticket builds against that are agreed but whose ticket is not done. Derived, never stored. */
  speculative?: SpeculativeContract[];
  /** A claimed ticket whose contract was revoked or whose producer was cancelled. The claim stays. */
  agreementRevoked?: AgreementRevoked[];
  /** What an agent is told about the above, in the words every surface shares (`brief-lines.ts`). */
  guidanceLines?: string[];
}

/**
 * A contract that is agreed while its ticket is not done: the consumer works speculatively.
 * The revision is what the consumer is built against (its pin or newest answer), else the
 * producer's own manual revision; null for a repository source this read cannot see.
 */
export interface SpeculativeContract {
  producerIssueId: string;
  producerRepositoryId: string | null;
  producerWorkspace: string | null;
  producerIdentifier: string;
  sourceName: string;
  revisionLabel: string | null;
  commitSha: string | null;
  producerStatus: string | null;
}

export interface AgreementRevoked {
  producerIdentifier: string;
  sourceName: string | null;
  state: "revoked" | "cancelled";
  by: string | null;
  at: string | null;
  reason: string | null;
}

export interface ContractHold {
  producer: string;
  workspace: string | null;
  identifier: string;
  state: Exclude<Producer["state"], "agreed"> | "unavailable";
  reason: string;
  since: string | null;
  /** The source's name, when the producer is readable and declares one. */
  sourceName?: string | null;
  /** Who revoked the agreement, and why, when `state` is revoked. */
  revokedBy?: string | null;
  revokedReason?: string | null;
  /** The hub's name for a producer workspace whose database is not on this computer. */
  missingWorkspace?: string | null;
}

type CrossRow = CrossBlockerDetail & { producerId: string | null; resolvedAt: string | null };
type Edge = {
  relationId: string | null; consumer: string; target: string; repository: string | null;
  producer: string; identifier: string; type: "blocks" | "contract";
};
type Options = PeerReaders & {
  /** Only interactive detail rows need the saved edge identity for their menus. */
  includeRelationIds?: boolean;
  ids?: string[];
  target?: string;
  home?: string;
  hub?: DatabaseSync;
  /** A page may already have read this producer for a different workspace. */
  readProducer?: typeof producerFact;
  /** Batched variant of `readProducer`, used when a caller caches facts across workspaces. */
  readProducers?: (db: DatabaseSync, ids: readonly string[]) => Map<string, Producer | null>;
};

export function holdingCrossBlockers<T extends { resolved: boolean; unresolvable: boolean }>(blockers: readonly T[]): T[] {
  return blockers.filter(blocker => !blocker.resolved || blocker.unresolvable);
}

export function crossBlockerSummary({ identifier, workspace, status, unresolvable }: CrossBlockerDetail) {
  return { identifier, workspace, status, unresolvable };
}

export function describeCrossBlocker(blocker: { identifier: string; workspace?: string; unresolvable: boolean }): string {
  const where = blocker.workspace ? `${blocker.identifier} in ${blocker.workspace}` : blocker.identifier;
  return blocker.unresolvable ? `${where} (cannot be resolved on this machine)` : where;
}

type HardFact = { key: string; producerId: string; identifier: string; title: string; status: string; category: string | null; resolvedAt: string | null; hidden: number };

/** Portable links never fall back to numbers. Only legacy hub links use identifiers. */
function hardFacts(db: DatabaseSync, column: "id" | "identifier", keys: string[]) {
  const categorized = stmt(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_statuses'").get();
  const facts = stmt(db, `SELECT i.${column} AS key, i.id AS producerId, i.identifier, i.title, i.status,
    COALESCE(i.completed_at, i.cancelled_at) AS resolvedAt, ${categorized ? "COALESCE(s.category, '')" : "NULL"} AS category, ${voidedSql(db, "i")} AS hidden
    FROM issues i ${categorized ? "LEFT JOIN workspace_statuses s ON s.id=i.status" : ""}
    WHERE i.${column} IN (SELECT value FROM json_each(?))`).all(JSON.stringify(keys)) as HardFact[];
  return new Map(facts.map(row => [row.key, row]));
}

const isResolved = (fact: HardFact) => fact.category === null
  ? (RESOLVED_STATUSES as readonly string[]).includes(fact.status)
  : (RESOLVED_CATEGORIES as readonly string[]).includes(fact.category);

function hardRow(workspace: string, identifier: string, facts: Map<string, HardFact> | undefined, key: string): CrossRow {
  const fact = facts?.get(key);
  const resolved = !!fact && isResolved(fact);
  return { identifier: fact?.identifier ?? identifier, workspace, status: fact?.status ?? null, resolved,
    unresolvable: !fact, missing: !facts ? "workspace" : !fact ? "task" : null,
    title: fact?.title ?? null, producerId: fact?.producerId ?? null, resolvedAt: fact?.resolvedAt ?? null };
}

/** Legacy links still belong to a slug on this machine. A missing consumer file
 * must not hide incoming links recorded in the hub itself. */
export function legacyBlockers(hub: DatabaseSync, slug: string, options: Options) {
  const { target, openByPath } = options;
  const result = new Map<string, CrossRow[]>();
  const links = stmt(hub, `SELECT c.blocked_identifier AS target, c.blocker_identifier AS identifier,
    c.blocker_ws AS workspace, w.path FROM cross_links c LEFT JOIN workspaces w ON w.slug=c.blocker_ws
    WHERE c.blocked_ws=? AND c.type='blocks' ${target ? "AND c.blocked_identifier=?" : ""}
    ORDER BY c.id`).all(slug, ...(target ? [target] : [])) as
    Array<{ target: string; identifier: string; workspace: string; path: string | null }>;
  const byWorkspace = new Map<string, Map<string, HardFact>>();
  const groups = new Map<string, typeof links>();
  for (const link of links) {
    const group = groups.get(link.workspace) ?? [];
    group.push(link);
    groups.set(link.workspace, group);
  }
  for (const [workspace, group] of groups) {
    const path = group[0]!.path;
    if (!path) continue;
    const borrowed = openByPath?.get(path);
    const db = borrowed ?? openReadOnly(path);
    if (!db) continue;
    try {
      byWorkspace.set(workspace, hardFacts(db, "identifier", group.map(link => link.identifier)));
    } catch {
      // An unreadable workspace holds its dependents.
    } finally {
      if (!borrowed) db.close();
    }
  }
  for (const { target, workspace, identifier } of links) {
    // A link another device's void left in this machine's hub: nothing waits on a voided ticket.
    if (byWorkspace.get(workspace)?.get(identifier)?.hidden) continue;
    const rows = result.get(target) ?? [];
    rows.push(hardRow(workspace, identifier, byWorkspace.get(workspace), identifier));
    result.set(target, rows);
  }
  return result;
}

/** One read per producer repository across both kinds of portable dependencies.
 * A missing hub can hide legacy links, never a gate stored in the consumer. */
export function resolveGates(store: Pick<WorkspaceStore, "slug" | "db">, options: Options & { contractsOnly?: boolean; holdsOnly?: boolean } = {}) {
  const contracts = new Map<string, ContractHold[]>();
  const speculative = new Map<string, SpeculativeContract[]>();
  let crossBlockers = new Map<string, CrossRow[]>();
  const home = options.home ?? stapleHome();
  const foreignGateSql = options.contractsOnly ? "('contract')" : startGateSql;
  const hasAnyEdges =
    (stmt(store.db, "SELECT EXISTS(SELECT 1 FROM relations WHERE type='contract') AS any").get() as { any: number }).any === 1 ||
    (stmt(store.db, `SELECT EXISTS(SELECT 1 FROM foreign_relations WHERE type IN ${foreignGateSql}) AS any`).get() as { any: number }).any === 1;
  const selected = hasAnyEdges && options.ids ? JSON.stringify(options.ids) : null;
  const filter = (column: string) => selected ? " AND " + column + " IN (SELECT value FROM json_each(?))" : "";
  // Local hard blockers already have a batched index and an atomic checkout guard.
  // Only start gates (blocks, contract) are read: verified-with and may-affect never hold start.
  const edges = hasAnyEdges
    ? (stmt(store.db, `SELECT NULL AS relationId, r.blocked_id AS consumer, '' AS target, NULL AS repository,
      r.blocker_id AS producer, i.identifier AS identifier, r.type
    FROM relations r JOIN issues i ON r.blocker_id=i.id WHERE r.type='contract'${filter("r.blocked_id")}
    UNION ALL SELECT r.id, r.local_issue_id, i.identifier, r.other_repository_id, r.other_issue_id, r.other_identifier, r.type
    FROM foreign_relations r JOIN issues i ON i.id=r.local_issue_id
    WHERE r.type IN ${foreignGateSql}${filter("r.local_issue_id")} ORDER BY identifier`).all(...(selected ? [selected, selected] : [])) as Edge[])
    : [];

  /** The producer facts a contract needs, all from one read of the producer's database. */
  type Agreement = { fact: Producer | null; status: HardFact | undefined; revision: { label: string; commit: string | null } | null };
  function agreementsOf(db: DatabaseSync, ids: Iterable<string>): Map<string, Agreement> {
    const keys = [...new Set(ids)];
    if (!keys.length) return new Map();
    const facts: Map<string, Producer | null> = options.readProducers
      ? options.readProducers(db, keys)
      : options.readProducer
        ? new Map(keys.map(key => [key, options.readProducer!(db, key)] as const))
        : producerFacts(db, keys);
    // Only an agreed producer can make a consumer speculative; only then is its status worth a read.
    const agreed = options.holdsOnly ? [] : keys.filter(key => facts.get(key)?.state === "agreed");
    const statuses = agreed.length ? hardFacts(db, "id", agreed) : new Map<string, HardFact>();
    const manualItems = options.holdsOnly ? [] : agreed.flatMap(key => {
      const fact = facts.get(key);
      return fact?.source?.definition.kind === "manual" ? [{ id: key, kind: "manual" as const, source: fact.source }] : [];
    });
    const manualRevisions = manualItems.length ? ticketRevisions(ticketReader(db), manualItems) : null;
    return new Map(keys.map(key => {
      const fact = facts.get(key) ?? null;
      let revision: Agreement["revision"] = null;
      const read = manualRevisions?.get(key);
      if (read?.label) revision = { label: read.label, commit: read.history?.at(-1)?.commit ?? null };
      return [key, { fact, status: statuses.get(key), revision }];
    }));
  }

  function checkContract(edge: Edge, agreement: Agreement | null, workspace: string | null, missingWorkspace: string | null = null) {
    const fact = agreement?.fact ?? null;
    if (fact?.state === "agreed") {
      const status = agreement!.status;
      if (status && !isResolved(status)) {
        const list = speculative.get(edge.consumer) ?? [];
        list.push({
          producerIssueId: edge.producer, producerRepositoryId: edge.repository, producerWorkspace: workspace,
          producerIdentifier: fact.identifier, sourceName: fact.source?.definition.name ?? fact.title,
          revisionLabel: agreement!.revision?.label ?? null, commitSha: agreement!.revision?.commit ?? null,
          producerStatus: status.status,
        });
        speculative.set(edge.consumer, list);
      }
      return;
    }
    const state = fact?.state ?? "unavailable";
    const identifier = fact?.identifier ?? edge.identifier;
    const revoked = fact?.source?.revocation;
    const why = state === "cancelled" ? "the source ticket was cancelled"
      : state === "revoked" && revoked ? revoked.by + " revoked the agreement · " + revoked.reason
      : state === "conflict" ? "resolve the source sync conflict"
      : state === "unknown_status" ? "choose a recognized status for the source ticket"
      : state === "unknown" ? "unrecognized source record"
      : state === "unavailable" ? (workspace ? "ticket not found"
        : missingWorkspace ? identifier + " is in " + missingWorkspace + ", which is not on this computer"
        : "workspace not on this computer")
      : "not agreed yet";
    const holds = contracts.get(edge.consumer) ?? [];
    holds.push({ producer: edge.producer, workspace, identifier, state,
      reason: "Contract " + identifier + " · " + why,
      since: state === "cancelled" ? fact?.cancelledAt ?? null : revoked?.at ?? null,
      sourceName: fact?.source?.definition.name ?? null,
      revokedBy: state === "revoked" ? revoked?.by ?? null : null,
      revokedReason: state === "revoked" ? revoked?.reason ?? null : null,
      ...(state === "unavailable" && !workspace ? { missingWorkspace } : {}) });
    contracts.set(edge.consumer, holds);
  }

  const foreign = new Map<string, Edge[]>();
  const localContracts = edges.filter(edge => edge.repository === null);
  if (localContracts.length) {
    const local = agreementsOf(store.db, localContracts.map(edge => edge.producer));
    for (const edge of localContracts) checkContract(edge, local.get(edge.producer) ?? null, store.slug);
  }
  for (const edge of edges) {
    if (edge.repository === null) continue;
    const group = foreign.get(edge.repository) ?? [];
    group.push(edge);
    foreign.set(edge.repository, group);
  }
  function read(hub: DatabaseSync | null) {
    if (hub && !options.contractsOnly) crossBlockers = legacyBlockers(hub, store.slug, options);
    for (const [id, group] of foreign) {
      const resolved = hub && readRegistered(hub, "repository_id", id, (db, row) => {
        const hard = group.filter(edge => edge.type === "blocks").map(edge => edge.producer);
        const sources = group.filter(edge => edge.type === "contract").map(edge => edge.producer);
        return { workspace: row.slug, facts: hard.length ? hardFacts(db, "id", hard) : new Map<string, HardFact>(),
          agreements: agreementsOf(db, sources) };
      }, { home, openByPath: options.openByPath });
      // A registered workspace whose file is gone still has a name worth saying.
      const missing = !resolved && hub ? registeredSlug(hub, id) : null;
      for (const edge of group) {
        if (edge.type === "contract") {
          checkContract(edge, resolved?.agreements.get(edge.producer) ?? null, resolved?.workspace ?? null, missing);
        } else if (!resolved?.facts.get(edge.producer)?.hidden) {
          const rows = crossBlockers.get(edge.target) ?? [];
          const row = hardRow(resolved?.workspace ?? "", edge.identifier, resolved?.facts, edge.producer);
          // Sync can bring a portable link to a machine that already has the same legacy link.
          const duplicate = !row.unresolvable && rows.some(other =>
            !other.unresolvable && other.workspace === row.workspace && other.identifier === row.identifier);
          if (options.includeRelationIds && edge.relationId) row.relationId = edge.relationId;
          if (!duplicate) rows.push(row);
          crossBlockers.set(edge.target, rows);
        }
      }
      foreign.delete(id);
    }
  }
  if (options.hub) read(options.hub);
  else if (!options.contractsOnly || foreign.size) withHub(home, undefined, read, options.borrowedHub);
  if (foreign.size) read(null);
  if (speculative.size) builtAgainst(store.db, speculative);
  return { crossBlockers, contracts, speculative, hasTypedGates: edges.length > 0 };
}

function registeredSlug(hub: DatabaseSync, repositoryId: string): string | null {
  try {
    const row = stmt(hub, "SELECT slug FROM workspaces WHERE repository_id=? ORDER BY last_seen_at DESC, slug LIMIT 1").get(repositoryId) as { slug: string } | undefined;
    return row?.slug ?? null;
  } catch {
    return null;
  }
}

/**
 * Prefer the revision each speculative consumer is built against: its pin or newest answer on
 * that edge, from the consumer's own database in one query. The producer's revision stays the fallback.
 */
function builtAgainst(db: DatabaseSync, speculative: Map<string, SpeculativeContract[]>) {
  const own = readStoredRepositoryId(db);
  const verdicts = new Map<string, SourceVerdict[]>();
  for (const verdict of listVerdicts(db, { consumerIssueIds: [...speculative.keys()] })) {
    const key = `${verdict.consumerIssueId}\n${verdict.sourceRepositoryId}\n${verdict.sourceIssueId}`;
    verdicts.set(key, [...verdicts.get(key) ?? [], verdict]);
  }
  for (const [consumer, list] of speculative) {
    for (const item of list) {
      const repository = item.producerRepositoryId ?? own;
      const { verdict } = baselineOf(verdicts.get(`${consumer}\n${repository}\n${item.producerIssueId}`) ?? []);
      const label = revisionLabel(verdict);
      if (!label) continue;
      item.revisionLabel = label;
      item.commitSha = verdict?.commit ?? null;
    }
  }
}

export function ticketCoordination(store: WorkspaceStore, issue: Issue, options: Options = {}): {
  crossBlockers: CrossBlockerDetail[];
  coordination?: TicketCoordination;
  contractHolds?: ContractHold[];
} {
  const gates = resolveGates(store, { ...options, ids: [issue.id], target: issue.identifier });
  const rows = gates.crossBlockers.get(issue.identifier) ?? [];
  const holds = gates.contracts.get(issue.id) ?? [];
  const crossBlockers = rows.map(({ producerId: _producer, resolvedAt: _at, ...row }) => row);
  // Keep the original payload for workspaces with Labs off and no stored typed gates.
  const enabled = issue.kind !== "idea" && store.labFlagState("coordination").effective;
  if (!enabled && !gates.hasTypedGates) return { crossBlockers };
  const category = store.categoryOf(issue.status);
  const execution = category === "done" ? "Done" : category === "cancelled" ? "Stopped"
    : category === "active" || category === "review" || category === "gated" ? "Running" : "Not started";
  const waitingOn = [...(store.unresolvedBlockersFor([issue.id]).get(issue.id) ?? []),
    ...holdingCrossBlockers(rows).map(row => row.identifier)];
  const contracts = holds.map(hold => hold.reason);
  const waiting = waitingOn.length > 0 || (!issue.checkoutAgent && contracts.length > 0);
  const dependencies = category === "blocked" ? "Blocked" : waiting && !store.isResolvedStatus(issue.status) ? "Waiting" : "Clear";
  const coordination: TicketCoordination = { execution, dependencies, waitingOn, contracts };
  // Derived each read: a producer that finishes, or an agreement that is revoked, clears it.
  const speculative = store.isResolvedStatus(issue.status) ? [] : gates.speculative.get(issue.id) ?? [];
  const agreementRevoked: AgreementRevoked[] = !issue.checkoutAgent || store.isResolvedStatus(issue.status) ? []
    : holds.flatMap(hold => hold.state === "revoked" || hold.state === "cancelled" ? [{
      producerIdentifier: hold.identifier, sourceName: hold.sourceName ?? null, state: hold.state,
      by: hold.revokedBy ?? null, at: hold.since, reason: hold.revokedReason ?? null,
    }] : []);
  if (speculative.length) coordination.speculative = speculative;
  if (agreementRevoked.length) coordination.agreementRevoked = agreementRevoked;
  const guidanceLines = coordinationGuidanceLines({ ref: issue.identifier, speculative, agreementRevoked });
  if (guidanceLines.length) coordination.guidanceLines = guidanceLines;
  return { crossBlockers, coordination, ...(enabled || holds.length ? { contractHolds: holds } : {}) };
}

export function agentCoordination(store: WorkspaceStore, issue: Issue, options?: Options) {
  const { crossBlockers, coordination } = ticketCoordination(store, issue, options);
  return { crossBlockers: crossBlockers.map(({ title: _title, missing: _missing, ...row }) => row),
    ...(coordination ? { coordination } : {}) };
}
