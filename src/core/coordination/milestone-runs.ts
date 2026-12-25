/**
 * Grouped milestone runs (DESIGN-SPEC §4.12, board 9-07): the live runs working one milestone,
 * across the workspaces on this computer, read as one group. A group holds the owner workspace's
 * run over the milestone, every other workspace's `milestone-ref` run over its part of it, and
 * any run over an epic the milestone has as a stream ("3 runs · 2 on the milestone, 1 on epic
 * EXE-530").
 *
 * Read-only apart from Pause all and Stop all, which go through each run's own `RunStore`, so
 * a group action is exactly the per-run actions a person could take one by one. Runs are
 * machine-local: nothing here is journaled or synchronized.
 *
 * A workspace the milestone references that this computer cannot read is reported `not_here`
 * with how many members it holds; it is never read as done.
 */
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { stapleHome } from "../../config/home.js";
import { milestoneReferences, milestoneStreams } from "../cloud/coordination.js";
import { openReadOnly } from "../hub-read.js";
import { milestoneGroups, type MilestoneStream } from "../milestone-references.js";
import type { EffectiveQueueRow } from "../queue-store.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import type { Run, RunTicket } from "../run-store.js";
import type { OverlapPolicy } from "../settings-registry.js";
import type { WorkspaceStore } from "../store.js";
import { ticketBranches } from "../ticket-branch.js";
import { MAX_TREE_DEPTH, StapleError } from "../types.js";
import { shownRun } from "../run-references.js";
import { visibleSql, voidedSql } from "../visibility.js";
import { readRegistered } from "../workspace-tickets.js";
import { activeDeferralFor, listWorkspaceOverlaps, predictOverlap, type OverlapFile, type OverlapPair, type OverlapTicket, type UncheckedBranch } from "./overlap.js";
import { resolveGates, type SpeculativeContract } from "./resolver.js";

export interface MilestoneRunStore {
  slug: string;
  store: WorkspaceStore;
}

export interface MilestoneRunOptions {
  home?: string;
  openByPath?: ReadonlyMap<string, DatabaseSync>;
  now?: string;
}

/** How a run reaches the milestone: its owner's run, a referencing workspace's part, or a stream epic. */
export type GroupedRunVia = "milestone" | "milestone-ref" | "epic";

export interface GroupedTicketOverlap {
  pairKey: string;
  otherRef: string;
  otherWorkspace: string;
  otherAgent: string | null;
  files: string[];
}

export interface GroupedRun {
  runId: string;
  workspace: string;
  actor: string;
  startedBy: string | null;
  state: Run["state"];
  scope: Run["scope"];
  via: GroupedRunVia;
  /** The milestone stream the run works, in the milestone's stream order; null when none applies. */
  stream: { key: string; name: string; workspace: string | null } | null;
  /** Null between tickets: the page reads it as "Picking the next ticket". */
  currentTicket: {
    issueId: string;
    identifier: string;
    title: string | null;
    takenAt: string;
    heldSeconds: number;
    speculative: SpeculativeContract[] | null;
    overlaps: GroupedTicketOverlap[];
  } | null;
}

export interface GroupedOverlapSide {
  repositoryId: string;
  workspace: string;
  issueId: string;
  identifier: string;
  title: string;
  agent: string | null;
  /** The live run in this group working it, when one is. */
  runId: string | null;
}

export interface GroupedOverlap {
  pairKey: string;
  policy: OverlapPolicy;
  files: string[];
  tickets: [GroupedOverlapSide, GroupedOverlapSide];
  /** Where each side's claim on a shared file comes from: a branch diff, the worklog, or declared paths. */
  provenance: Array<{ path: string; issue: FileProvenance; other: FileProvenance }>;
}

export interface FileProvenance {
  path: string;
  source: OverlapFile["source"];
  branchName: string | null;
  at: string | null;
}

/** A ready ticket an overlap holds before anyone takes it, under `queue.overlapPolicy = hold`. */
export interface HeldBeforeTake {
  pairKey: string;
  files: string[];
  candidate: { issueId: string; identifier: string; workspace: string; branch: string | null; releasedBy: string | null; releasedAt: string | null };
  liveClaim: { issueId: string; identifier: string; workspace: string; agent: string | null; branch: string | null };
}

export interface GroupedTicketTaken {
  runId: string;
  workspace: string;
  actor: string;
  issueId: string;
  identifier: string;
  title: string | null;
  outcome: RunTicket["outcome"];
  takenAt: string;
  recordedAt: string | null;
  speculative: SpeculativeContract[] | null;
}

export interface GroupedUpNext {
  workspace: string;
  issueId: string;
  identifier: string;
  title: string;
  speculative: SpeculativeContract[] | null;
  /** Another live ticket changing the same files, under `warn`: worth knowing, not a hold. */
  overlap: { files: string[]; others: string[] } | null;
}

export type HeldKind = "blocked" | "agreement" | "overlap" | "deferred" | "gated" | "on_hold";

export interface GroupedHeld {
  workspace: string;
  issueId: string;
  identifier: string;
  title: string;
  kind: HeldKind;
  /** `Waiting on FDS-42, FDS-43`, `Waits on agreement · EXE-524`, `Held · overlaps EXE-532`, `Held · deferred for EXE-522`. */
  reason: string;
}

export interface GroupedTiles {
  done: number;
  /** Every leaf member counted, done or not. */
  total: number;
  /** Leaf members not yet resolved. */
  openTotal: number;
  atWork: number;
  ready: number;
  heldByGraph: number;
  inReview: number;
  inReviewRefs: string[];
  elapsedSeconds: number;
  /** The tightest `--until` among the group's runs, as seconds from its start; null without one. */
  budgetSeconds: number | null;
}

export interface MilestoneRunGroup {
  groupKey: string;
  milestone: { repositoryId: string; issueId: string; identifier: string | null; title: string | null; ownerWorkspace: string | null };
  workspaces: Array<{ slug: string; repositoryId: string; overlapPolicy: OverlapPolicy; runCount: number }>;
  absentWorkspaces: Array<{ repositoryId: string; slug: string | null; status: "not_here"; memberCount: number }>;
  startedBy: string | null;
  startedAt: string;
  state: "active" | "paused";
  scopeSummary: string;
  overlapPoliciesDiffer: boolean;
  runs: GroupedRun[];
  overlaps: GroupedOverlap[];
  uncheckedBranches: UncheckedBranch[];
  heldBeforeTake: HeldBeforeTake[];
  tiles: GroupedTiles;
  ticketsTaken: GroupedTicketTaken[];
  upNext: GroupedUpNext[];
  heldByGraph: GroupedHeld[];
}

type Entry = { ws: MilestoneRunStore; repositoryId: string; run: Run; via: GroupedRunVia; epic: { issueId: string; identifier: string | null } | null };
type Draft = { repositoryId: string; issueId: string; identifier: string | null; ownerWorkspace: string | null; entries: Entry[] };

/** A workspace's repository identity as overlap detection names it. */
export function repositoryOf(store: WorkspaceStore): string {
  return readStoredRepositoryId(store.db) ?? `local:${store.slug}`;
}

export function groupKeyOf(repositoryId: string, issueId: string): string {
  return `${repositoryId}:${issueId}`;
}

/** Every live run reaching a milestone, by group key. Cheap: no queue, hub or overlap reads. */
function collectGroups(stores: readonly MilestoneRunStore[]): Map<string, Draft> {
  // Stream epics, by the epic's portable identity: an epic run counts toward each milestone streaming it.
  const epicStreams = new Map<string, Array<{ repositoryId: string; milestoneId: string; identifier: string }>>();
  for (const ws of stores) {
    const owner = repositoryOf(ws.store);
    const rows = ws.store.db.prepare(`SELECT ms.milestone_id, ms.repository_id, ms.epic_issue_id, i.identifier, i.status
        FROM milestone_streams ms JOIN issues i ON i.id = ms.milestone_id
        WHERE ms.kind = 'epic' AND ms.epic_issue_id IS NOT NULL`).all() as Array<{ milestone_id: string; repository_id: string; epic_issue_id: string; identifier: string; status: string }>;
    for (const row of rows) {
      if (ws.store.isResolvedStatus(row.status)) continue;
      const key = `${row.repository_id}:${row.epic_issue_id}`;
      epicStreams.set(key, [...epicStreams.get(key) ?? [], { repositoryId: owner, milestoneId: row.milestone_id, identifier: row.identifier }]);
    }
  }
  const drafts = new Map<string, Draft>();
  const add = (repositoryId: string, issueId: string, identifier: string | null, ownerWorkspace: string | null, entry: Entry) => {
    const key = groupKeyOf(repositoryId, issueId);
    const draft = drafts.get(key) ?? { repositoryId, issueId, identifier, ownerWorkspace, entries: [] };
    draft.identifier ??= identifier;
    draft.ownerWorkspace ??= ownerWorkspace;
    draft.entries.push(entry);
    drafts.set(key, draft);
  };
  for (const ws of stores) {
    const repositoryId = repositoryOf(ws.store);
    for (const run of ws.store.runs().list({ live: true })) {
      const scope = run.scope;
      if (scope.kind === "milestone") {
        add(repositoryId, scope.issueId, scope.identifier, ws.slug, { ws, repositoryId, run, via: "milestone", epic: null });
      } else if (scope.kind === "milestone-ref") {
        add(scope.repositoryId, scope.issueId, scope.identifier, scope.ownerWorkspace, { ws, repositoryId, run, via: "milestone-ref", epic: null });
      } else if (scope.kind === "issue") {
        for (const stream of epicStreams.get(`${repositoryId}:${scope.issueId}`) ?? []) {
          const owner = stores.find((other) => repositoryOf(other.store) === stream.repositoryId);
          add(stream.repositoryId, stream.milestoneId, stream.identifier, owner?.slug ?? null,
            { ws, repositoryId, run, via: "epic", epic: { issueId: scope.issueId, identifier: scope.identifier } });
        }
      }
    }
  }
  // A lone owner run over a milestone nobody else works and nothing coordinates is a plain run.
  for (const [key, draft] of drafts) {
    if (draft.entries.length >= 2 || draft.entries.some((entry) => entry.via !== "milestone")) continue;
    const owner = draft.entries[0]!.ws.store;
    const coordinated = owner.db.prepare(`SELECT 1 FROM milestone_refs WHERE milestone_id = ?
        UNION ALL SELECT 1 FROM milestone_streams WHERE milestone_id = ? LIMIT 1`).get(draft.issueId, draft.issueId);
    if (!coordinated) drafts.delete(key);
  }
  return drafts;
}

/**
 * The milestone groups the live runs on this computer form, newest first. `hub` resolves the
 * owner and referenced workspaces that are not open here; without it this computer's hub is read.
 */
export function listGroupedMilestoneRuns(
  hub: DatabaseSync | null, stores: readonly MilestoneRunStore[], options: MilestoneRunOptions = {},
): MilestoneRunGroup[] {
  const drafts = collectGroups(stores);
  if (drafts.size === 0) return [];
  return withHubDb(hub, options.home ?? stapleHome(), (db) =>
    [...drafts.values()].map((draft) => groupView(db, stores, draft, options))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.groupKey.localeCompare(b.groupKey)));
}

/** Pause every live run in a milestone's group. Runs already paused are left as they are. */
export function pauseMilestoneRunGroup(
  stores: readonly MilestoneRunStore[], milestoneRepositoryId: string, milestoneIssueId: string, actor: string, _note?: string | null,
): { groupKey: string; runIds: string[] } {
  return controlGroup(stores, milestoneRepositoryId, milestoneIssueId, (entry) => {
    if (entry.run.state === "active") entry.ws.store.runs().setState(entry.run.id, "paused", actor);
  });
}

/** Stop every live run in a milestone's group: each records who stopped it, and releases what it held. */
export function stopMilestoneRunGroup(
  stores: readonly MilestoneRunStore[], milestoneRepositoryId: string, milestoneIssueId: string, actor: string, note?: string | null,
): { groupKey: string; runIds: string[] } {
  return controlGroup(stores, milestoneRepositoryId, milestoneIssueId, (entry, draft) => {
    entry.ws.store.runs().stop(entry.run.id, actor, note?.trim() || `Stopped every run on milestone ${draft.identifier ?? draft.issueId}`);
  });
}

function controlGroup(
  stores: readonly MilestoneRunStore[], repositoryId: string, issueId: string, act: (entry: Entry, draft: Draft) => void,
): { groupKey: string; runIds: string[] } {
  const groupKey = groupKeyOf(repositoryId, issueId);
  const draft = collectGroups(stores).get(groupKey);
  if (!draft) throw new StapleError("not_found", "No live runs work this milestone on this computer.", { groupKey });
  const done = new Set<string>();
  for (const entry of draft.entries) {
    // An epic run streaming two milestones is acted on once.
    if (done.has(entry.run.id)) continue;
    done.add(entry.run.id);
    act(entry, draft);
  }
  return { groupKey, runIds: [...done] };
}

function withHubDb<T>(hub: DatabaseSync | null, home: string, fn: (hub: DatabaseSync | null) => T): T {
  if (hub) return fn(hub);
  const opened = openReadOnly(join(home, "hub.db"));
  try {
    return fn(opened);
  } finally {
    opened?.close();
  }
}

function registeredSlug(hub: DatabaseSync | null, repositoryId: string): string | null {
  if (!hub) return null;
  try {
    return (hub.prepare("SELECT slug FROM workspaces WHERE repository_id = ? ORDER BY last_seen_at DESC, slug LIMIT 1").get(repositoryId) as { slug: string } | undefined)?.slug ?? null;
  } catch {
    return null;
  }
}

/**
 * The issues and every descendant of them, in one database, each with the one it stands under
 * there. A voided one is left out, and what sits beneath it stands under the ancestor above it.
 */
function descendants(db: DatabaseSync, roots: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  if (roots.length === 0) return out;
  const rows = db.prepare(`WITH RECURSIVE tree(id, depth, under, hidden) AS (
      SELECT id, 0, NULL, 0 FROM issues WHERE id IN (SELECT value FROM json_each(?)) AND ${visibleSql(db)}
      UNION SELECT i.id, t.depth + 1, CASE WHEN t.hidden THEN t.under ELSE t.id END, ${voidedSql(db, "i")}
        FROM issues i JOIN tree t ON i.parent_id = t.id WHERE t.depth < ${MAX_TREE_DEPTH}
    ) SELECT DISTINCT id, under FROM tree WHERE NOT hidden`).all(JSON.stringify(roots)) as Array<{ id: string; under: string | null }>;
  for (const row of rows) out.set(row.id, row.under ?? out.get(row.id) ?? null);
  return out;
}

/** What the owner's database says about the milestone: itself, its own members, its references and its streams. */
type OwnerRead = {
  identifier: string;
  title: string;
  members: ReturnType<typeof descendants>;
  refs: ReturnType<typeof milestoneReferences>;
  streams: MilestoneStream[];
};

function readOwnerDb(db: DatabaseSync, issueId: string): OwnerRead | null {
  const milestone = db.prepare("SELECT identifier, title FROM issues WHERE id = ?").get(issueId) as { identifier: string; title: string } | undefined;
  if (!milestone) return null;
  const roots = (db.prepare("SELECT issue_id FROM milestone_members WHERE milestone_id = ?").all(issueId) as Array<{ issue_id: string }>).map((row) => row.issue_id);
  const members = descendants(db, roots);
  members.delete(issueId);
  const streams = milestoneStreams(db, issueId).map(({ matches: _matches, ...rule }) => ({ ...rule, workspace: null, members: [] }));
  return { identifier: milestone.identifier, title: milestone.title, members, refs: milestoneReferences(db, issueId), streams };
}

function groupView(hub: DatabaseSync | null, stores: readonly MilestoneRunStore[], draft: Draft, options: MilestoneRunOptions): MilestoneRunGroup {
  const now = options.now ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  const byRepository = new Map(stores.map((ws) => [repositoryOf(ws.store), ws] as const));
  const ownerWs = byRepository.get(draft.repositoryId) ?? null;

  // The owner: open here, else read-only through the hub, else not on this computer.
  let owner: OwnerRead | null = null;
  let ownerSlug = ownerWs?.slug ?? draft.ownerWorkspace;
  if (ownerWs) {
    owner = readOwnerDb(ownerWs.store.db, draft.issueId);
    if (owner) {
      try {
        // The milestone's own stream order, as its page shows it.
        owner.streams = milestoneGroups(ownerWs.store, draft.issueId, ownerWs.store.milestones().streamMembers(draft.issueId)).ordered;
      } catch {
        // The saved rules, in their saved order.
      }
    }
  } else if (hub) {
    owner = readRegistered(hub, "repository_id", draft.repositoryId, (db, row) => {
      ownerSlug = row.slug;
      return readOwnerDb(db, draft.issueId);
    }, { home: options.home, openByPath: options.openByPath });
  }

  // Members by workspace: the owner's own, and each referenced workspace's part of it.
  const memberSets = new Map<string, { ws: MilestoneRunStore; ids: OwnerRead["members"] }>();
  const absent = new Map<string, MilestoneRunGroup["absentWorkspaces"][number]>();
  if (ownerWs && owner) memberSets.set(draft.repositoryId, { ws: ownerWs, ids: owner.members });
  if (!ownerWs && !owner) {
    absent.set(draft.repositoryId, { repositoryId: draft.repositoryId, slug: ownerSlug ?? registeredSlug(hub, draft.repositoryId), status: "not_here", memberCount: 0 });
  }
  const refsByRepository = new Map<string, string[]>();
  for (const ref of owner?.refs ?? []) {
    if (ref.repositoryId === draft.repositoryId) continue;
    refsByRepository.set(ref.repositoryId, [...refsByRepository.get(ref.repositoryId) ?? [], ref.issueId]);
  }
  for (const [repositoryId, ids] of refsByRepository) {
    const ws = byRepository.get(repositoryId);
    if (ws) memberSets.set(repositoryId, { ws, ids: descendants(ws.store.db, ids) });
    else absent.set(repositoryId, { repositoryId, slug: registeredSlug(hub, repositoryId), status: "not_here", memberCount: ids.length });
  }

  const entries = dedupeEntries(draft.entries);
  const currentOf = new Map<string, Entry>();
  for (const entry of entries) {
    const open = currentTicketOf(entry.run);
    if (open) currentOf.set(`${entry.repositoryId}:${open.issueId}`, entry);
  }

  // Observed overlaps that touch the group's work: a member or a ticket one of its runs holds.
  const groupTickets = new Set([...currentOf.keys()]);
  for (const [repositoryId, set] of memberSets) for (const id of set.ids.keys()) groupTickets.add(`${repositoryId}:${id}`);
  const overlaps: GroupedOverlap[] = [];
  const unchecked = new Map<string, UncheckedBranch>();
  const collectUnchecked = (branches: UncheckedBranch[]) => {
    for (const branch of branches) unchecked.set(JSON.stringify([branch.workspace, branch.identifier, branch.branch]), branch);
  };
  const seenPairs = new Set<string>();
  const scanned = new Set<string>();
  const participants = new Map<string, MilestoneRunStore>([...memberSets.entries()].map(([repositoryId, set]) => [repositoryId, set.ws] as const));
  for (const entry of entries) participants.set(entry.repositoryId, entry.ws);
  const titles = new Map<string, string>();
  for (const [repositoryId, ws] of participants) {
    if (scanned.has(repositoryId)) continue;
    scanned.add(repositoryId);
    let scan;
    try {
      scan = listWorkspaceOverlaps(ws.store, { openByPath: options.openByPath, ...(hub ? { hub } : {}) });
    } catch {
      continue;
    }
    collectUnchecked(scan.uncheckedBranches);
    for (const pair of scan.overlaps) {
      const a = `${pair.issue.repositoryId}:${pair.issue.issueId}`;
      const b = `${pair.other.repositoryId}:${pair.other.issueId}`;
      if (seenPairs.has(pair.pairKey) || (!groupTickets.has(a) && !groupTickets.has(b))) continue;
      seenPairs.add(pair.pairKey);
      overlaps.push(overlapView(pair, scan.policy, currentOf));
      titles.set(a, pair.issue.title);
      titles.set(b, pair.other.title);
    }
  }

  // Each member workspace's pickup answer, limited to the milestone's members.
  const upNext: GroupedUpNext[] = [];
  const heldByGraph: GroupedHeld[] = [];
  const heldBeforeTake: HeldBeforeTake[] = [];
  let done = 0;
  let total = 0;
  let atWork = 0;
  const inReviewRefs: string[] = [];
  // One read scope per workspace: the live claims each overlap prediction compares against are read once.
  for (const [, { ws, ids }] of memberSets) ws.store.readScope(() => {
    const store = ws.store;
    if (ids.size === 0) return;
    const facts = store.db.prepare(`SELECT id, identifier, title, status, checkout_agent FROM issues WHERE id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([...ids.keys()])) as Array<{ id: string; identifier: string; title: string; status: string; checkout_agent: string | null }>;
    const parents = new Set(ids.values());
    for (const row of facts) {
      if (parents.has(row.id)) continue;
      total += 1;
      const category = store.categoryOf(row.status);
      if (store.isResolvedStatus(row.status)) done += 1;
      else if (category === "review") inReviewRefs.push(row.identifier);
      else if (category === "active" && row.checkout_agent) atWork += 1;
    }
    const policy = overlapPolicyOf(store);
    let rows: EffectiveQueueRow[] = [];
    try {
      rows = store.queue().effectiveQueue({}).rows.filter((row) => ids.has(row.issueId) && row.eligibility !== "resolved");
    } catch {
      rows = [];
    }
    const handled = new Set<string>();
    const candidates = rows.filter((row) =>
      row.eligibility === "eligible"
      || (row.eligibility === "blocked" && (row.detail?.coordination?.overlap?.held || row.detail?.coordination?.deferred)),
    );
    let speculative = new Map<string, SpeculativeContract[]>();
    try {
      speculative = resolveGates(store, { ids: candidates.map((row) => row.issueId), contractsOnly: true, openByPath: options.openByPath }).speculative;
    } catch {
      // Advisory: a failed read shows no cue.
    }
    for (const row of candidates) {
      const issue = store.getIssue(row.issueId);
      const deferral = safe(() => activeDeferralFor(store, row.issueId, { openByPath: options.openByPath }));
      if (deferral) {
        handled.add(row.issueId);
        heldByGraph.push({ workspace: ws.slug, issueId: row.issueId, identifier: row.identifier, title: row.title, kind: "deferred", reason: `Held · deferred for ${deferral.otherIdentifier}` });
        continue;
      }
      const prediction = safe(() => predictOverlap(store, issue, { policy, openByPath: options.openByPath, ...(hub ? { hub } : {}) }));
      if (prediction) collectUnchecked(prediction.uncheckedBranches);
      if (prediction?.held) {
        handled.add(row.issueId);
        const others = [...new Set(prediction.overlaps.map((pair) => pair.other.identifier))];
        heldByGraph.push({ workspace: ws.slug, issueId: row.issueId, identifier: row.identifier, title: row.title, kind: "overlap", reason: `Held · overlaps ${others.join(", ")}` });
        const branch = ticketBranches(store, [row.issueId]).get(row.issueId)?.name ?? null;
        const released = lastRelease(store.db, row.issueId);
        for (const pair of prediction.overlaps) {
          heldBeforeTake.push({
            pairKey: pair.pairKey, files: pair.files,
            candidate: { issueId: row.issueId, identifier: row.identifier, workspace: ws.slug, branch, releasedBy: released?.actor ?? null, releasedAt: released?.at ?? null },
            liveClaim: { issueId: pair.other.issueId, identifier: pair.other.identifier, workspace: pair.other.workspace, agent: pair.other.checkoutAgent,
              branch: pair.matches.find((match) => match.other.branchName)?.other.branchName ?? null },
          });
        }
        continue;
      }
      if (row.eligibility !== "eligible") continue;
      handled.add(row.issueId);
      const shared = prediction && prediction.overlaps.length ? {
        files: [...new Set(prediction.overlaps.flatMap((pair) => pair.files))].sort(),
        others: [...new Set(prediction.overlaps.map((pair) => pair.other.identifier))],
      } : null;
      const contracts = speculative.get(row.issueId) ?? [];
      upNext.push({ workspace: ws.slug, issueId: row.issueId, identifier: row.identifier, title: row.title, speculative: contracts.length ? contracts : null, overlap: shared });
    }
    for (const row of rows) {
      if (handled.has(row.issueId)) continue;
      const held = heldRow(row);
      if (held) heldByGraph.push({ workspace: ws.slug, issueId: row.issueId, identifier: row.identifier, title: row.title, ...held });
    }
  });

  const runs = entries.map((entry) => runView(entry, owner?.streams ?? [], draft.repositoryId, overlaps, nowMs))
    .sort((a, b) => a.order - b.order || a.view.runId.localeCompare(b.view.runId))
    .map((item) => item.view);

  const ticketsTaken: GroupedTicketTaken[] = entries.flatMap((entry) => {
    const { tickets } = shownRun(entry.ws.store, entry.run);
    const named = new Map((entry.ws.store.db.prepare("SELECT id, title FROM issues WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(tickets.map((ticket) => ticket.issueId))) as Array<{ id: string; title: string }>).map((row) => [row.id, row.title]));
    return tickets.map((ticket) => ({
      runId: entry.run.id, workspace: ticket.workspace ?? entry.ws.slug, actor: entry.run.actor, issueId: ticket.issueId, identifier: ticket.identifier,
      title: named.get(ticket.issueId) ?? null, outcome: ticket.outcome, takenAt: ticket.takenAt, recordedAt: ticket.recordedAt, speculative: ticket.speculative,
    }));
  }).sort((a, b) => a.takenAt.localeCompare(b.takenAt) || a.runId.localeCompare(b.runId));

  const startedAt = entries.map((entry) => entry.run.startedAt).sort()[0]!;
  const until = entries.map((entry) => entry.run.budget.until).filter((at): at is string => at !== null).sort()[0] ?? null;
  const workspaces = new Map<string, MilestoneRunGroup["workspaces"][number]>();
  for (const [repositoryId, ws] of [...(ownerWs ? [[draft.repositoryId, ownerWs] as const] : []), ...participants]) {
    if (!workspaces.has(ws.slug)) workspaces.set(ws.slug, { slug: ws.slug, repositoryId, overlapPolicy: overlapPolicyOf(ws.store), runCount: 0 });
  }
  for (const entry of entries) workspaces.get(entry.ws.slug)!.runCount += 1;
  const policies = new Set([...workspaces.values()].map((ws) => ws.overlapPolicy));

  return {
    groupKey: groupKeyOf(draft.repositoryId, draft.issueId),
    milestone: { repositoryId: draft.repositoryId, issueId: draft.issueId, identifier: owner?.identifier ?? draft.identifier, title: owner?.title ?? null, ownerWorkspace: ownerSlug ?? null },
    workspaces: [...workspaces.values()],
    absentWorkspaces: [...absent.values()],
    startedBy: entries.map((entry) => entry.run.startedBy).find((who) => who !== null) ?? null,
    startedAt,
    state: entries.some((entry) => entry.run.state === "active") ? "active" : "paused",
    scopeSummary: scopeSummary(entries),
    overlapPoliciesDiffer: policies.size > 1,
    runs,
    overlaps,
    uncheckedBranches: [...unchecked.values()],
    heldBeforeTake,
    tiles: {
      done, total, openTotal: total - done, atWork, ready: upNext.length, heldByGraph: heldByGraph.length,
      inReview: inReviewRefs.length, inReviewRefs,
      elapsedSeconds: Math.max(0, Math.round((nowMs - Date.parse(startedAt)) / 1000)),
      budgetSeconds: until === null ? null : Math.max(0, Math.round((Date.parse(until) - Date.parse(startedAt)) / 1000)),
    },
    ticketsTaken,
    upNext,
    heldByGraph,
  };
}

/** One entry per run: an epic run streaming the milestone twice is listed once. */
function dedupeEntries(entries: readonly Entry[]): Entry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => !seen.has(entry.run.id) && (seen.add(entry.run.id), true));
}

/** The ticket a run is working now: its last one without an outcome. */
function currentTicketOf(run: Run): RunTicket | null {
  for (let at = run.tickets.length - 1; at >= 0; at -= 1) if (run.tickets[at]!.outcome === null) return run.tickets[at]!;
  return null;
}

function safe<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

function overlapPolicyOf(store: WorkspaceStore): OverlapPolicy {
  return (safe(() => store.getSetting("queue.overlapPolicy")) ?? "warn") as OverlapPolicy;
}

function lastRelease(db: DatabaseSync, issueId: string): { actor: string; at: string } | null {
  const row = db.prepare("SELECT actor, created_at FROM events WHERE issue_id = ? AND kind IN ('release', 'claim_released_stale') ORDER BY seq DESC LIMIT 1")
    .get(issueId) as { actor: string; created_at: string } | undefined;
  return row ? { actor: row.actor, at: row.created_at } : null;
}

/** Why a member waits on the graph, in the words the page shows; null when it is not held by it. */
function heldRow(row: EffectiveQueueRow): { kind: HeldKind; reason: string } | null {
  const detail = row.detail ?? {};
  if (row.eligibility === "gated") {
    const queuedBy = detail.queuedBy as { identifier: string } | undefined;
    return { kind: "gated", reason: queuedBy ? `Waits on approval · ${queuedBy.identifier}` : "Waits on approval" };
  }
  if (row.eligibility !== "blocked") return null;
  if (detail.pickupHold) {
    const hold = detail.pickupHold as { owner: string };
    return { kind: "on_hold", reason: `On hold for ${hold.owner}` };
  }
  if (Array.isArray(detail.contracts)) {
    const holds = detail.contracts as Array<{ identifier: string }>;
    return { kind: "agreement", reason: `Waits on agreement · ${[...new Set(holds.map((hold) => hold.identifier))].join(", ")}` };
  }
  const blockers = [...(detail.blockers as string[] | undefined ?? []), ...((detail.crossBlockers as Array<{ identifier: string }> | undefined) ?? []).map((blocker) => blocker.identifier)];
  return { kind: "blocked", reason: blockers.length ? `Waiting on ${blockers.join(", ")}` : "Blocked" };
}

function side(ticket: OverlapTicket, currentOf: ReadonlyMap<string, Entry>): GroupedOverlapSide {
  return {
    repositoryId: ticket.repositoryId, workspace: ticket.workspace, issueId: ticket.issueId, identifier: ticket.identifier,
    title: ticket.title, agent: ticket.checkoutAgent, runId: currentOf.get(`${ticket.repositoryId}:${ticket.issueId}`)?.run.id ?? null,
  };
}

function provenanceOf(file: OverlapFile): FileProvenance {
  return { path: file.path, source: file.source, branchName: file.branchName ?? null, at: file.at };
}

function overlapView(pair: OverlapPair, policy: OverlapPolicy, currentOf: ReadonlyMap<string, Entry>): GroupedOverlap {
  return {
    pairKey: pair.pairKey, policy, files: pair.files,
    tickets: [side(pair.issue, currentOf), side(pair.other, currentOf)],
    provenance: pair.matches.map((match) => ({
      path: match.issue.path === match.other.path || !match.issue.path.includes("*") ? match.issue.path : match.other.path,
      issue: provenanceOf(match.issue), other: provenanceOf(match.other),
    })),
  };
}

function runView(entry: Entry, streams: readonly MilestoneStream[], ownerRepositoryId: string, overlaps: readonly GroupedOverlap[], nowMs: number): { order: number; view: GroupedRun } {
  const scope = entry.run.scope;
  const byEpic = entry.epic ? streams.findIndex((stream) => stream.kind === "epic" && stream.epicIssueId === entry.epic!.issueId && stream.repositoryId === entry.repositoryId) : -1;
  const byWorkspace = byEpic >= 0 ? -1 : streams.findIndex((stream) => stream.kind === "workspace" && stream.repositoryId === entry.repositoryId);
  const at = byEpic >= 0 ? byEpic : byWorkspace;
  const rule = at >= 0 ? streams[at]! : null;
  // Without a rule, the owner's default stream leads and the others follow.
  const order = at >= 0 ? at : entry.repositoryId === ownerRepositoryId ? -1 : streams.length;
  const stream = rule
    ? { key: rule.key, name: rule.name, workspace: rule.workspace ?? entry.ws.slug }
    : { key: `workspace:${entry.repositoryId}`, name: entry.ws.store.prefix, workspace: entry.ws.slug };
  const open = currentTicketOf(entry.run);
  let currentTicket: GroupedRun["currentTicket"] = null;
  if (open) {
    const title = (entry.ws.store.db.prepare("SELECT title FROM issues WHERE id = ?").get(open.issueId) as { title: string } | undefined)?.title ?? null;
    const key = `${entry.repositoryId}:${open.issueId}`;
    const mine = overlaps.flatMap((overlap) => {
      const [a, b] = overlap.tickets;
      const self = `${a.repositoryId}:${a.issueId}` === key ? a : `${b.repositoryId}:${b.issueId}` === key ? b : null;
      if (!self) return [];
      const other = self === a ? b : a;
      return [{ pairKey: overlap.pairKey, otherRef: other.identifier, otherWorkspace: other.workspace, otherAgent: other.agent, files: overlap.files }];
    });
    currentTicket = {
      issueId: open.issueId, identifier: open.identifier, title, takenAt: open.takenAt,
      heldSeconds: Math.max(0, Math.round((nowMs - Date.parse(open.takenAt)) / 1000)),
      speculative: open.speculative, overlaps: mine,
    };
  }
  return {
    order,
    view: {
      runId: entry.run.id, workspace: entry.ws.slug, actor: entry.run.actor, startedBy: entry.run.startedBy, state: entry.run.state,
      scope, via: entry.via, stream, currentTicket,
    },
  };
}

/** `3 runs · 2 on the milestone, 1 on epic EXE-530`. */
function scopeSummary(entries: readonly Entry[]): string {
  const onMilestone = entries.filter((entry) => entry.via !== "epic").length;
  const epics = new Map<string, number>();
  for (const entry of entries) {
    if (entry.via !== "epic") continue;
    const name = entry.epic?.identifier ?? entry.epic?.issueId ?? "?";
    epics.set(name, (epics.get(name) ?? 0) + 1);
  }
  const parts = [
    ...(onMilestone ? [`${onMilestone} on the milestone`] : []),
    ...[...epics].map(([name, count]) => `${count} on epic ${name}`),
  ];
  return `${entries.length} run${entries.length === 1 ? "" : "s"} · ${parts.join(", ")}`;
}
