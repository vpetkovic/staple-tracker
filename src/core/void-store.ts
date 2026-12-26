/**
 * Voiding a record that should never have existed, and restoring it (`design/semantics.md`,
 * "Voided records").
 *
 * Cancelling says it was decided not to do something, and that stays context. Voiding says the
 * record was a mistake: it and everything under it leave what agents read, in one reasoned write
 * a person makes, and one more write brings them back. No row is deleted.
 *
 * A voided ticket or epic moves to the workspace's cancelled status and keeps what it was in
 * `void_prior`; an idea's status never moves, so it keeps its own. Everything that names it from
 * elsewhere is taken out and kept in `void_prior` too: `blocks` edges, its queue entry, milestone
 * memberships and the evidence that cites it, plan links and idea blockers, its horizon, and
 * cross-workspace links. Each is kept once, on the row a restore will read it from.
 *
 * `void_prior` is all a restore reads. Events do not replicate, and a device that joined from a
 * snapshot has none, so a restore works the same on every device.
 *
 * The write is refused, naming every reason, when anyone may have started on any of it: a mistake
 * nobody acted on is what a void is for. The hub is another database, so its links are removed
 * and restored after the workspace's own write, at best effort, and what failed is said.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { readLocalLease } from "./cloud/lease-store.js";
import { insertEvent } from "./event-log.js";
import { Hub } from "./hub.js";
import { withHub } from "./hub-read.js";
import type { MilestoneHoldings } from "./milestone-store.js";
import type { ListPlace } from "./milestones.js";
import { IDEA_KIND, displayRef, isPlanKind } from "./plan.js";
import { scaffoldedFromOf, undoneScaffoldOf } from "./plan-provenance.js";
import type { PlanHoldings } from "./plan-store.js";
import type { WorkspaceStore } from "./store.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import { ticketBranches } from "./ticket-branch.js";
import { noteRelease } from "./ticket-flow.js";
import { MAX_TREE_DEPTH, StapleError, holdsLiveOrigin, type PersonDecision } from "./types.js";
import { isDefined, removalTarget, usableTarget } from "./vocabulary-targets.js";
import { readRegistered } from "./workspace-tickets.js";

/** A `blocks` edge, as its row held it. */
interface Edge {
  blocker: string;
  blocked: string;
  by: string | null;
  at: string;
}

/** A cross-workspace link of the hub: which end this record is, and what the other one is called. */
interface CrossEnd {
  end: "blocker" | "blocked";
  other: string;
}

/** What a voided row was, and what named it (`issues.void_prior`). Absent keys held nothing. */
interface VoidPrior {
  status: string;
  /** Derivation wrote that status, and may move it again. */
  derived?: true;
  cancelledAt?: string;
  /** Whose it was: a claim another device made while it was voided writes its own. */
  assignee?: string;
  /** What a blocked ticket waited for. */
  blocked?: { owner: string | null; action: string | null; at: string | null };
  edges?: Edge[];
  queue?: ListPlace;
  milestones?: MilestoneHoldings;
  plan?: PlanHoldings;
  crossLinks?: CrossEnd[];
}

interface Row {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  status_version: number;
  derived_status: string | null;
  parent_id: string | null;
  origin_kind: string;
  origin_id: string | null;
  checkout_agent: string | null;
  started_at: string | null;
  cancelled_at: string | null;
  gate_state: string | null;
  gate_owner: string | null;
  branch: string | null;
  source: string | null;
  assignee: string | null;
  blocked_transition_at: string | null;
  unblock_owner: string | null;
  unblock_action: string | null;
  voided_at: string | null;
  void_root: string | null;
  void_prior: string | null;
  plan_maturity: string | null;
}

/** One record a void would take, or a restore brought back. */
export interface VoidedRecord {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  /** Its status before, and after. The same on an idea, and on a ticket already cancelled. */
  from: string;
  to: string;
}

export interface VoidPreview {
  root: { id: string; identifier: string; title: string; kind: string };
  /** The record and everything under it, a parent before its children. */
  records: VoidedRecord[];
  /** Why it is refused, by record; empty when it may be voided. */
  blockers: Array<{ identifier: string; title: string; problems: string[] }>;
  /** What the void takes out of the rest of the workspace, as sentences. A restore puts it back. */
  removes: string[];
  /** Names this preview: a void that carries it is refused if anything here has changed since. */
  fingerprint: string;
}

export interface VoidResult extends Omit<VoidPreview, "blockers" | "fingerprint"> {
  reason: string;
  /** What this machine could not do beside it: a cross-workspace link the hub still holds. */
  warnings: string[];
}

export interface RestoreResult {
  root: { id: string; identifier: string; title: string; kind: string };
  records: VoidedRecord[];
  /** What did not come back, or came back differently, each as a sentence. */
  notes: string[];
}

export interface VoidOptions {
  person?: PersonDecision | null;
}

/** What a void needs of the store beyond its public writes. */
export interface VoidSeam {
  /** The record a restore names: a write's target, voided or not. Its id. */
  target: (ref: string) => string;
  /** Edges into this issue were written one by one: say its set once, and wake or release it. */
  blockersMoved: (blockedId: string, finding: boolean, actor: string | null) => void;
  assertNoCycle: (blockedId: string, blockerId: string) => void;
  /** A child of this parent left for good. */
  childLeft: (parentId: string, trigger: string, actor: string | null) => void;
  /** Re-derive these issues and everything above them. */
  rederive: (ids: readonly string[], trigger: string, actor: string | null) => void;
}

/** Work an experiment's own rules hold together across workspaces: voiding would break it silently. */
const TYPED_DEPENDENCY = `SELECT 1 FROM relations WHERE type IN ('contract', 'may-affect') AND (blocker_id = :id OR blocked_id = :id)
  UNION ALL SELECT 1 FROM foreign_relations WHERE local_issue_id = :id
  UNION ALL SELECT 1 FROM milestone_checkpoint_links WHERE issue_id = :id LIMIT 1`;

/** The same, held by another workspace: its tickets that depend on one of these, and its milestones a checkpoint ties to one. */
const FOREIGN_DEPENDENTS = `SELECT f.other_issue_id AS id, i.identifier FROM foreign_relations f JOIN issues i ON i.id = f.local_issue_id
    WHERE f.other_repository_id = :own AND f.other_issue_id IN (SELECT value FROM json_each(:ids))
  UNION SELECT l.issue_id, m.identifier FROM milestone_checkpoint_links l JOIN issues m ON m.id = l.milestone_id
    WHERE l.repository_id = :own AND l.issue_id IN (SELECT value FROM json_each(:ids)) ORDER BY 2`;

/** Everything one void takes, read before any of it is written ({@link VoidStore.gather}). */
export interface VoidSet {
  rows: Row[];
  /** Records that stay, and leave only the tracker's dependencies and lists. */
  leaving: Row[];
  priors: Map<string, VoidPrior>;
  /** `rows` as a preview shows them, in the same order. */
  records: VoidedRecord[];
  blockers: VoidPreview["blockers"];
  removes: string[];
  fingerprint: string;
}

/** One device voided it and another has it open: it is in sight, and would stay so under a voided parent (`voidConflictSql`). */
export const CONTESTED = "was voided on one device and worked on on another (staple doctor says how to settle it)";

/** What the guards read of the whole subtree at once ({@link VoidStore.problems}). */
interface Evidence {
  /** The live run holding each issue. */
  runs: ReadonlyMap<string, string>;
  branches: ReadonlyMap<string, string>;
  /** What other workspaces on this machine hold of each issue, as `workspace APP-12`. */
  dependents: ReadonlyMap<string, string[]>;
}

export class VoidStore {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly seam: VoidSeam,
  ) {}

  private get db(): DatabaseSync {
    return this.store.db;
  }

  // ---------- void ----------

  /** What voiding this record would take, and every reason it may not. Writes nothing. */
  preview(ref: string): VoidPreview {
    return this.plan(this.store.writeTarget(ref).id).preview;
  }

  /**
   * Void a record and everything under it: a person's write, with a reason. `expect` is the
   * fingerprint of the preview the person confirmed.
   */
  void(ref: string, input: { reason: string; expect?: string | null }, actor: string | null, options: VoidOptions = {}): VoidResult {
    const { result, held } = this.store.journaled(() => {
      const id = this.store.writeTarget(ref).id;
      this.store.assertLabFlag("retraction");
      const reason = input.reason?.trim() ?? "";
      if (!reason) throw new StapleError("validation", "Say why it should never have existed: a void needs a reason.");
      if (!options.person) throw personOnly("Voiding a record", `staple void ${ref.trim()} --reason "…" --person`);
      const planned = this.plan(id);
      const { preview } = planned;
      if (input.expect === "") throw new StapleError("validation", "The preview's fingerprint is empty. Preview it, and confirm with the fingerprint that names what was shown.", { field: "expect" });
      if (preview.blockers.length > 0) throw refusal(preview);
      if (input.expect != null && input.expect !== preview.fingerprint) {
        throw new StapleError(
          "revision_conflict",
          `Not voided: what it would take changed since the preview (it is at ${preview.fingerprint}, not ${input.expect}). Preview ${preview.root.identifier} again and confirm what it shows now.`,
          { fingerprint: preview.fingerprint },
        );
      }
      this.write(planned.set, preview.root, reason, actor, options.person);
      const { blockers: _none, fingerprint: _shown, ...voided } = preview;
      return { result: { ...voided, reason, warnings: [] as string[] }, held: planned.set };
    });
    this.cutCrossLinks(held, result.warnings);
    return result;
  }

  /** Take what a set held out of this machine's hub, once the workspace's own write is in. Best effort: what failed is said in `warnings`. */
  cutCrossLinks(set: VoidSet, warnings: string[]): void {
    for (const [id, { crossLinks }] of set.priors) {
      // A record that went back to its idea number is named in the hub by the one it had.
      const own = [...set.rows, ...set.leaving].find((row) => row.id === id)!.identifier;
      for (const link of crossLinks ?? []) this.crossLink("remove", own, link, warnings);
    }
  }

  /** Read everything a void of this record touches: its rows, what names them, and why it may not. */
  private plan(rootId: string): { set: VoidSet; preview: VoidPreview } {
    const set = this.gather([rootId]);
    const root = set.rows[0]!;
    const { records, blockers, removes, fingerprint } = set;
    return { set, preview: { root: { id: root.id, identifier: root.identifier, title: root.title, kind: root.kind }, records, blockers, removes, fingerprint } };
  }

  /**
   * Everything a void of these records, each with everything under it, touches. `leaving` are
   * records that stay, and only give up what names them in the tracker: an epic that goes back to
   * being an idea (`unscaffold.ts`), which waits on nothing and is in no queue or milestone.
   */
  gather(ids: readonly string[], leaving: readonly string[] = []): VoidSet {
    const rows = this.subtree(ids, (row) => row.voided_at === null);
    const going = leaving.map((id) => this.row(id)!);
    const priors = this.holdings([...rows, ...going]);
    // An idea keeps its place in the plan.
    for (const row of going) delete priors.get(row.id)!.plan;
    const records = rows.map((row) => ({ id: row.id, identifier: row.identifier, title: row.title, kind: row.kind, from: row.status, to: this.voidedStatus(row) }));
    // Everything under it is asked, what was voided on its own before and the work under that included:
    // it keeps its own void, but somebody at work there is at work under this record all the same.
    const under = this.subtree(ids, () => true);
    const evidence = this.evidence([...under, ...going].map((row) => row.id));
    const blockers = [
      ...going.map((row) => ({ identifier: row.identifier, title: row.title, problems: this.problems(row, evidence, { leaving: true }) })),
      ...under.map((row) => ({ identifier: row.identifier, title: row.title, problems: this.problems(row, evidence) })),
    ].filter((entry) => entry.problems.length > 0);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([rows.map((row) => [row.id, row.parent_id, row.status_version]), [...priors]]))
      .digest("hex")
      .slice(0, 16);
    return { rows, leaving: going, priors, records, blockers, removes: this.removals([...rows, ...going], priors), fingerprint };
  }

  /** These records and everything under them that `take` accepts, a parent before its children. A row it refuses keeps its subtree. */
  private subtree(ids: readonly string[], take: (row: Row) => boolean): Row[] {
    const children = this.store.stmt("SELECT * FROM issues WHERE parent_id = ? ORDER BY created_at, rowid");
    const rows: Row[] = [];
    const seen = new Set<string>();
    let level = ids.map((id) => this.row(id)!);
    for (let depth = 0; level.length > 0 && depth <= MAX_TREE_DEPTH; depth += 1) {
      const taken = level.filter((row) => !seen.has(row.id) && take(row));
      for (const row of taken) seen.add(row.id);
      rows.push(...taken);
      level = taken.flatMap((row) => children.all(row.id) as unknown as Row[]);
    }
    return rows;
  }

  /** A ticket goes to the workspace's cancelled status, unless it is in one; an idea's status never moves. */
  private voidedStatus(row: Row): string {
    if (row.kind === IDEA_KIND || this.store.categoryOf(row.status) === "cancelled") return row.status;
    return this.store.primaryStatusFor("cancelled");
  }

  private evidence(ids: string[]): Evidence {
    return {
      runs: this.store.runs().liveRunsHolding(new Set(ids)),
      branches: new Map([...ticketBranches(this.store, ids)].map(([id, branch]) => [id, branch.name])),
      dependents: this.foreignDependents(ids),
    };
  }

  /** Read off every other workspace registered here. One this machine cannot read says nothing. */
  private foreignDependents(ids: string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const own = readStoredRepositoryId(this.db);
    if (own === null) return out;
    withHub(stapleHome(), undefined, (hub) => {
      const peers = hub.prepare("SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id <> ? ORDER BY id").all(own) as Array<{ id: string }>;
      for (const peer of peers) {
        try {
          readRegistered(hub, "repository_id", peer.id, (db, ws) => {
            for (const row of db.prepare(FOREIGN_DEPENDENTS).all({ own, ids: JSON.stringify(ids) }) as Array<{ id: string; identifier: string }>) {
              out.set(row.id, [...(out.get(row.id) ?? []), `${ws.slug} ${row.identifier}`]);
            }
            return true;
          });
        } catch {
          /* a workspace an older build left without the tables holds none */
        }
      }
    });
    return out;
  }

  /**
   * Why one record may not be voided, each as a clause; empty when it may. One that is `leaving`
   * (an epic going back to being an idea) may link an external issue, as an idea may, and what
   * derivation says of the work under it is asked of that work.
   */
  private problems(row: Row, { runs, branches, dependents }: Evidence, { leaving = false }: { leaving?: boolean } = {}): string[] {
    const problems: string[] = [];
    if (this.store.isHorizon(row.id)) problems.push("is a horizon (a person removes it in the plan)");
    else if (row.kind === "milestone") problems.push("is a milestone (cancel it instead)");
    if (row.identifier.includes("+")) problems.push("holds a stand-in number until sync settles it (sync first)");
    const category = this.store.categoryOf(row.status);
    // Voided already, what a claim left on it is a claim that lost to the void ({@link revive} clears it).
    const settled = row.voided_at !== null && category === "cancelled";
    if (settled) {
      if (readLocalLease(this.db, row.id) !== null) problems.push("is leased by this device");
    } else if (row.checkout_agent !== null) problems.push(`is checked out by ${row.checkout_agent}`);
    else if (readLocalLease(this.db, row.id) !== null) problems.push("is leased by this device");
    if (row.voided_at !== null && !settled && row.kind !== IDEA_KIND) problems.push(CONTESTED);
    if (leaving && row.derived_status === row.status) {
      // A report about its children, who answer for themselves.
    } else if (category === "done") problems.push(`is ${row.status}`);
    else if (category === "active" || category === "review") problems.push(`was started (it is ${row.status})`);
    else if (row.started_at !== null && !leaving) problems.push(`was started on ${row.started_at.slice(0, 10)}`);
    if (row.gate_state === "pending") problems.push(`is parked behind a review gate${row.gate_owner ? ` awaiting ${row.gate_owner}` : ""}`);
    else if (row.gate_state === "changes_requested") problems.push("has a review gate that asked for changes");
    const attempt = this.store.stmt("SELECT agent FROM attempts WHERE issue_id = ? AND state <> 'ended' LIMIT 1").get(row.id) as { agent: string } | undefined;
    if (attempt) problems.push(`has an open attempt by ${attempt.agent}`);
    const run = runs.get(row.id);
    if (run !== undefined) problems.push(`belongs to the live run ${run} (stop it first)`);
    const branch = branches.get(row.id);
    if (branch !== undefined) problems.push(`has work on branch ${branch}`);
    const linked = this.store.stmt(`SELECT r.display_key AS key FROM external_links l JOIN external_resources r ON r.id = l.resource_id
        WHERE l.issue_id = ? ORDER BY l.position, l.created_at`).all(row.id) as Array<{ key: string }>;
    if (linked.length > 0 && !leaving) problems.push(`is linked to ${linked.map((link) => link.key).join(", ")} (unlink it first)`);
    if (row.source !== null || this.db.prepare(TYPED_DEPENDENCY).get({ id: row.id }) !== undefined) {
      problems.push("is part of an agreement with other work (remove its source or typed dependency first)");
    }
    const waiting = dependents.get(row.id);
    if (waiting) problems.push(`is depended on by ${waiting.join(", ")} (remove that dependency there first)`);
    return problems;
  }

  /** What each row was, and what names it from elsewhere. Reads only. */
  private holdings(rows: readonly Row[]): Map<string, VoidPrior> {
    const ids = rows.map((row) => row.id);
    const set = new Set(ids);
    const priors = new Map<string, VoidPrior>(
      rows.map((row) => [
        row.id,
        {
          status: row.status,
          ...(row.derived_status !== null && row.derived_status === row.status ? { derived: true as const } : {}),
          ...(row.cancelled_at !== null ? { cancelledAt: row.cancelled_at } : {}),
          ...(row.assignee !== null ? { assignee: row.assignee } : {}),
          ...(row.blocked_transition_at !== null || row.unblock_owner !== null || row.unblock_action !== null
            ? { blocked: { owner: row.unblock_owner, action: row.unblock_action, at: row.blocked_transition_at } }
            : {}),
        },
      ]),
    );
    const list = JSON.stringify(ids);
    const edges = this.store.stmt(`SELECT blocker_id AS blocker, blocked_id AS blocked, created_by AS "by", created_at AS at FROM relations
        WHERE type = 'blocks' AND (blocker_id IN (SELECT value FROM json_each(?)) OR blocked_id IN (SELECT value FROM json_each(?)))
        ORDER BY created_at, id`)
      .all(list, list) as unknown as Edge[];
    for (const edge of edges) (priors.get(set.has(edge.blocked) ? edge.blocked : edge.blocker)!.edges ??= []).push({ ...edge });
    for (const [id, queue] of this.store.queue().placesOf(set)) priors.get(id)!.queue = queue;
    for (const [id, milestones] of this.store.milestones().holdingsOf(set)) priors.get(id)!.milestones = milestones;
    for (const [id, plan] of this.store.plan().holdingsOf(ids)) priors.get(id)!.plan = plan;
    const slug = this.store.slug;
    const byIdentifier = new Map(rows.map((row) => [row.identifier, row.id]));
    const links = withHub(stapleHome(), [], (hub) =>
      hub.prepare("SELECT blocker_ws, blocker_identifier, blocked_ws, blocked_identifier FROM cross_links WHERE blocker_ws = ? OR blocked_ws = ? ORDER BY id").all(slug, slug),
    ) as Array<{ blocker_ws: string; blocker_identifier: string; blocked_ws: string; blocked_identifier: string }>;
    for (const link of links) {
      const end = link.blocker_ws === slug ? "blocker" : "blocked";
      const id = byIdentifier.get(end === "blocker" ? link.blocker_identifier : link.blocked_identifier);
      if (id !== undefined) (priors.get(id)!.crossLinks ??= []).push({ end, other: end === "blocker" ? link.blocked_identifier : link.blocker_identifier });
    }
    return priors;
  }

  /** What leaves the rest of the workspace, for a person to read before they confirm. */
  private removals(rows: readonly Row[], priors: ReadonlyMap<string, VoidPrior>): string[] {
    const out: string[] = [];
    const own = new Set(rows.map((row) => row.id));
    const name = (id: string): string => {
      const issue = this.store.issuesById([id]).get(id);
      return issue ? displayRef(issue) : id;
    };
    for (const row of rows) {
      const prior = priors.get(row.id)!;
      for (const edge of prior.edges ?? []) {
        if (own.has(edge.blocker) && own.has(edge.blocked)) continue;
        out.push(`${name(edge.blocked)} no longer waits on ${name(edge.blocker)}`);
      }
      if (prior.queue) out.push(`${row.identifier} leaves the pickup queue`);
      const { member, references, evidence } = prior.milestones ?? {};
      if (member) out.push(`${row.identifier} leaves milestone ${name(member.milestone)}`);
      for (const reference of references ?? []) out.push(`${name(reference.milestone)} no longer references ${row.identifier}`);
      for (const { milestone, mark } of evidence ?? []) out.push(`${row.identifier} is no longer evidence for "${mark.criterion}" on ${name(milestone)}`);
      const { horizon, links, blockers } = prior.plan ?? {};
      if (horizon) out.push(`${displayRef(row)} leaves the horizon ${this.store.issuesById([horizon]).get(horizon)?.title ?? horizon}`);
      for (const link of links ?? []) if (!own.has(link.idea) || !own.has(link.issue)) out.push(`${name(link.issue)} is no longer linked to ${name(link.idea)}`);
      for (const edge of blockers ?? []) if (!own.has(edge.idea) || !own.has(edge.blocker)) out.push(`${name(edge.idea)} no longer waits on ${name(edge.blocker)}`);
      for (const link of prior.crossLinks ?? []) {
        out.push(link.end === "blocker" ? `${link.other} no longer waits on ${row.identifier}` : `${row.identifier} no longer waits on ${link.other}`);
      }
    }
    return out;
  }

  /** Void a gathered set under one root, which the restore of any of it names. The workspace's own write; {@link cutCrossLinks} is the hub's. */
  write({ rows, leaving, priors, records }: VoidSet, root: { id: string; identifier: string }, reason: string, actor: string | null, person: PersonDecision): void {
    const now = this.store.journal.mutationAt();
    rows.forEach((row, index) => {
      const { from, to } = records[index]!;
      const moved = from !== to;
      this.update(
        row.id,
        {
          ...(moved ? { status: to, status_version: row.status_version + 1, cancelled_at: now, blocked_transition_at: null, unblock_owner: null, unblock_action: null } : {}),
          voided_at: now,
          voided_by: actor,
          void_reason: reason,
          void_root: root.id,
          void_prior: JSON.stringify(priors.get(row.id)),
          updated_at: now,
        },
        actor,
      );
      this.emit("issue_voided", row.id, actor, { identifier: row.identifier, from, to, reason, root: root.identifier, rootId: root.id, via: person.via });
    });
    const ids = new Set(rows.map((row) => row.id));
    this.store.queue().withdraw(new Set([...ids, ...leaving.map((row) => row.id)]), actor);
    const drop = this.store.stmt("DELETE FROM relations WHERE blocker_id = ? AND blocked_id = ? AND type = 'blocks'");
    const edges = [...priors.values()].flatMap((prior) => prior.edges ?? []);
    for (const edge of edges) drop.run(edge.blocker, edge.blocked);
    this.blockersMoved(edges, actor);
    this.store.milestones().withdraw(pick(priors, "milestones"), actor);
    this.store.plan().withdraw(pick(priors, "plan"), actor);
    // An idea derives nothing from what is under it.
    const parents = new Set([...rows, ...leaving].map((row) => row.parent_id).filter((id): id is string => id !== null && !ids.has(id)));
    for (const parentId of parents) if (this.row(parentId)!.kind !== IDEA_KIND) this.seam.childLeft(parentId, root.identifier, actor);
  }

  /**
   * Void a set gathered for several roots, none under another, as that many voids: each root is the
   * one its own subtree names, so each is restored without the others.
   */
  writeEach(set: VoidSet, rootIds: readonly string[], reason: string, actor: string | null, person: PersonDecision): void {
    const parents = new Map(set.rows.map((row) => [row.id, row.parent_id]));
    const rootOf = (id: string): string => {
      let at = id;
      for (let parent = parents.get(at); !rootIds.includes(at) && parent != null && parents.has(parent); parent = parents.get(at)) at = parent;
      return at;
    };
    const roots = new Map(set.rows.map((row) => [row.id, rootOf(row.id)]));
    for (const rootId of rootIds) {
      const mine = (id: string): boolean => roots.get(id) === rootId;
      const rows = set.rows.filter((row) => mine(row.id));
      const priors = new Map([...set.priors].filter(([id]) => mine(id)));
      this.write({ ...set, rows, leaving: [], priors, records: set.records.filter((record) => mine(record.id)) }, rows[0]!, reason, actor, person);
    }
  }

  /** Each issue whose blocker set these edges changed says so once. */
  private blockersMoved(edges: readonly Edge[], actor: string | null): void {
    const finding = this.store.stmt("SELECT 1 AS hit FROM issues WHERE id = ? AND origin_kind = 'finding'");
    const findings = new Map<string, boolean>();
    for (const edge of edges) findings.set(edge.blocked, findings.get(edge.blocked) === true || finding.get(edge.blocker) !== undefined);
    for (const [blockedId, released] of findings) this.seam.blockersMoved(blockedId, released, actor);
  }

  // ---------- restore ----------

  /** Bring back a voided record and everything voided with it: a person's write. */
  restore(ref: string, actor: string | null, options: VoidOptions = {}): RestoreResult {
    const { result, held } = this.store.journaled(() => {
      const id = this.seam.target(ref);
      this.store.assertLabFlag("retraction");
      const root = this.row(id)!;
      if (root.voided_at === null) {
        const undone = this.store.stmt("SELECT 1 AS hit FROM issues WHERE void_root = ? AND id <> ? LIMIT 1").get(root.id, root.id) !== undefined;
        throw new StapleError(
          "validation",
          `${root.identifier} "${root.title}" is not voided; there is nothing to restore.${undone ? " Its scaffold was undone, and the tasks that voided do not come back: scaffold it again to make them afresh from its breakdown." : ""}`,
          { identifier: root.identifier },
        );
      }
      if (!options.person) throw personOnly("Restoring a voided record", `staple void restore ${ref.trim()} --person`);
      // A task whose scaffold was undone stays voided: it may share this root, and it is no part of what was voided now.
      const rows = this.subtree([id], (row) => row.voided_at !== null && row.void_root === root.void_root && (row.id === id || undoneScaffoldOf(this.db, row) === null));
      this.assertRestorable(root);
      const notes: string[] = [];
      const priors = new Map(rows.map((row) => [row.id, priorOf(row)]));
      const records = rows.map((row) => this.revive(row, priors.get(row.id) ?? null, root, actor, options.person!, notes));
      this.putBack(rows, priors, actor, notes);
      // Deepest first, so each parent reads children that are already as they will be.
      this.seam.rederive(rows.map((row) => row.id).reverse(), root.identifier, actor);
      for (const record of records) record.to = this.row(record.id)!.status;
      return { result: { root: { id: root.id, identifier: root.identifier, title: root.title, kind: root.kind }, records, notes }, held: priors };
    });
    for (const [id, prior] of held) {
      for (const link of prior?.crossLinks ?? []) this.crossLink("add", this.store.getIssue(id).identifier, link, result.notes);
    }
    return result;
  }

  /** Refuse a restore that would leave a record where it cannot stand. */
  private assertRestorable(root: Row): void {
    const parent = root.parent_id === null ? undefined : this.row(root.parent_id);
    if (parent !== undefined && parent.voided_at !== null) {
      const above = parent.void_root === null ? parent : (this.row(parent.void_root) ?? parent);
      throw new StapleError(
        "validation",
        `${root.identifier} "${root.title}" sits under ${parent.identifier}, which is voided. Restore ${above.identifier} instead: staple void restore ${above.identifier} --person.`,
        { identifier: root.identifier, parent: parent.identifier, restore: above.identifier },
      );
    }
    // An epic of the plan stands under an idea: a sub-idea scaffolded before the one above it.
    if (parent !== undefined && parent.kind === IDEA_KIND && !isPlanKind(root.kind) && root.plan_maturity === null) {
      throw new StapleError(
        "validation",
        `${root.identifier} "${root.title}" sits under ${displayRef(parent)}, which is an idea ${scaffoldedFromOf(this.db, root) === null
            ? `and holds no tickets. Promote the idea first, then restore ${root.identifier} under it.`
            : "again and holds no tickets. Scaffold the idea instead: it makes the task afresh from its breakdown."}`,
        { identifier: root.identifier, parent: parent.identifier },
      );
    }
    const undone = undoneScaffoldOf(this.db, root);
    if (undone !== null) {
      throw new StapleError(
        "validation",
        `${root.identifier} "${root.title}" was made by a scaffold of "${undone.title}" that has been undone since. Scaffold ${undone.identifier ?? undone.ideaNumber ?? "the idea"} again instead: that makes the task afresh from its breakdown.`,
        { identifier: root.identifier, ideaId: undone.ideaId },
      );
    }
  }

  /** One row back to what it was, no longer voided. */
  private revive(row: Row, prior: VoidPrior | null, root: Row, actor: string | null, person: PersonDecision, notes: string[]): VoidedRecord {
    const now = this.store.journal.mutationAt();
    const columns: Record<string, unknown> = { voided_at: null, voided_by: null, void_reason: null, void_root: null, void_prior: null, updated_at: now };
    let to = row.status;
    // A status that moved since is somebody's work on another device, and stands.
    if (row.kind !== IDEA_KIND && this.store.categoryOf(row.status) === "cancelled") {
      to = this.priorStatus(row, prior, notes);
      columns.cancelled_at = prior?.cancelledAt ?? null;
      columns.blocked_transition_at = prior?.blocked?.at ?? null;
      columns.unblock_owner = prior?.blocked?.owner ?? null;
      columns.unblock_action = prior?.blocked?.action ?? null;
      if (to !== row.status) {
        columns.status = to;
        columns.status_version = row.status_version + 1;
      }
      columns.derived_status = prior?.derived === true ? to : null;
      // A claim another device's void outlived: the record it held was never started, nor is it its agent's.
      if (row.checkout_agent !== null || row.started_at !== null) {
        Object.assign(columns, { checkout_agent: null, checkout_at: null, started_at: null, assignee: prior?.assignee ?? null });
      }
    }
    const reopens = !holdsLiveOrigin(row.status) && holdsLiveOrigin(to);
    if (reopens) this.releaseTakenOrigin(row, columns, notes);
    this.update(row.id, columns, actor, reopens ? { reopens: true } : {});
    if (row.checkout_agent !== null && "checkout_agent" in columns) noteRelease(this.store, row, to, actor);
    this.emit("retraction_restored", row.id, actor, { identifier: row.identifier, from: row.status, to, root: root.identifier, rootId: root.id, via: person.via });
    return { id: row.id, identifier: row.identifier, title: row.title, kind: row.kind, from: row.status, to };
  }

  /** The status it had, or where that status's issues went when it was removed from the workspace. */
  private priorStatus(row: Row, prior: VoidPrior | null, notes: string[]): string {
    if (prior === null) {
      const to = this.store.primaryStatusFor("unstarted");
      notes.push(`${row.identifier} came back as ${to}: what it was before was not recorded`);
      return to;
    }
    if (isDefined(this.db, "status", prior.status)) return prior.status;
    const to = usableTarget(this.db, "status", prior.status, removalTarget(this.db, "status", prior.status)?.to ?? null, null) ?? this.store.primaryStatusFor("unstarted");
    notes.push(`${row.identifier} came back as ${to}: the status ${prior.status} was removed from this workspace`);
    return to;
  }

  /** An origin one open ticket holds at a time: what was filed for it meanwhile keeps it. */
  private releaseTakenOrigin(row: Row, columns: Record<string, unknown>, notes: string[]): void {
    if (row.origin_kind === "manual" || row.origin_id === null) return;
    const holder = (this.store.stmt("SELECT identifier, status FROM issues WHERE origin_kind = ? AND origin_id = ? AND id <> ?").all(row.origin_kind, row.origin_id, row.id) as Array<{ identifier: string; status: string }>)
      .find((other) => holdsLiveOrigin(other.status));
    if (!holder) return;
    columns.origin_id = null;
    notes.push(`${row.identifier} no longer names where it came from: ${holder.identifier} was filed for that since`);
  }

  /** Everything the void took out of the workspace, where both ends still stand. */
  private putBack(rows: readonly Row[], priors: ReadonlyMap<string, VoidPrior | null>, actor: string | null, notes: string[]): void {
    const held = rows.map((row) => ({ row, prior: priors.get(row.id) ?? null })).filter((entry): entry is { row: Row; prior: VoidPrior } => entry.prior !== null);
    const written: Edge[] = [];
    const insert = this.store.stmt("INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'blocks', ?, ?)");
    for (const { row, prior } of held) {
      for (const edge of prior.edges ?? []) {
        const otherId = edge.blocked === row.id ? edge.blocker : edge.blocked;
        const other = this.row(otherId);
        if (other === undefined) {
          notes.push(`${row.identifier}'s dependency on a ticket that is gone was not restored`);
          continue;
        }
        if (other.voided_at !== null) {
          this.leaveWith(other, (its) => (its.edges ??= []).push(edge), actor);
          notes.push(`${row.identifier}'s dependency with ${other.identifier} comes back when ${other.identifier} is restored`);
          continue;
        }
        try {
          this.seam.assertNoCycle(edge.blocked, edge.blocker);
        } catch (error) {
          if (!(error instanceof StapleError)) throw error;
          notes.push(`${row.identifier}'s dependency with ${other.identifier} was not restored: ${error.message}`);
          continue;
        }
        insert.run(edge.blocker, edge.blocked, edge.by, edge.at);
        written.push(edge);
      }
    }
    this.blockersMoved(written, actor);
    const inOrder = <T extends { index: number }>(place: (prior: VoidPrior) => T | undefined) =>
      held.filter(({ prior }) => place(prior) !== undefined).sort((a, b) => place(a.prior)!.index - place(b.prior)!.index);
    for (const { row, prior } of inOrder((prior) => prior.queue)) {
      if (!this.store.queue().putBack(row.id, prior.queue!, actor)) notes.push(`${row.identifier} is at the end of the pickup queue: neither ticket it stood beside is queued now`);
    }
    const ordered = [...inOrder((prior) => prior.milestones?.member), ...held.filter(({ prior }) => prior.milestones !== undefined && prior.milestones.member === undefined)];
    for (const { row, prior } of ordered) {
      for (const note of this.store.milestones().putBack(row.id, prior.milestones!, actor)) notes.push(`${row.identifier}: ${note}`);
    }
    for (const { row, prior } of held) {
      if (!prior.plan) continue;
      const { lost, waiting } = this.store.plan().putBack(row.id, prior.plan, actor);
      for (const note of lost) notes.push(`${row.identifier}: ${note}`);
      for (const [otherId, holdings] of waiting) {
        const other = this.row(otherId)!;
        this.leaveWith(other, (its) => {
          const plan = (its.plan ??= {});
          if (holdings.links) (plan.links ??= []).push(...holdings.links);
          if (holdings.blockers) (plan.blockers ??= []).push(...holdings.blockers);
        }, actor);
        notes.push(`${row.identifier}'s place in the plan beside ${other.identifier} comes back when ${other.identifier} is restored`);
      }
    }
    if (this.store.planningOn()) this.store.plan().settle(actor);
  }

  /** What still waits for a voided record's own restore moves into what that record keeps. */
  private leaveWith(other: Row, add: (prior: VoidPrior) => void, actor: string | null): void {
    const prior = priorOf(this.row(other.id)!);
    if (prior === null) return;
    add(prior);
    this.update(other.id, { void_prior: JSON.stringify(prior), updated_at: this.store.journal.mutationAt() }, actor);
  }

  // ---------- shared ----------

  private row(id: string): Row | undefined {
    return this.store.stmt("SELECT * FROM issues WHERE id = ?").get(id) as unknown as Row | undefined;
  }

  /** Write columns of one row and declare them; {@link requireTarget} is what refuses every other write. */
  private update(id: string, columns: Record<string, unknown>, actor: string | null, says: Record<string, unknown> = {}): void {
    const names = Object.keys(columns);
    this.db.prepare(`UPDATE issues SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(...(names.map((name) => columns[name]) as never[]), id);
    const { void_prior: prior, ...rest } = columns;
    const payload = { ...rest, ...("void_prior" in columns ? { void_prior: typeof prior === "string" ? (JSON.parse(prior) as unknown) : null } : {}), ...says };
    this.store.journal.record({ entity: "issue", entityId: id, verb: "update", payload, actor });
  }

  private emit(kind: string, issueId: string, actor: string | null, payload: Record<string, unknown>): void {
    insertEvent(this.db, { kind, issueId, actor, payload });
  }

  /** One hub link removed or added again. The hub is best effort: what fails is said, never thrown. */
  private crossLink(verb: "remove" | "add", own: string, link: CrossEnd, notes: string[]): void {
    const [blocker, blocked] = link.end === "blocker" ? [own, link.other] : [link.other, own];
    try {
      const hub = Hub.open();
      try {
        if (verb === "remove") hub.removeCrossLink(blocker, blocked);
        else hub.addCrossLink(blocker, blocked);
      } finally {
        hub.close();
      }
    } catch (error) {
      notes.push(`the cross-workspace link ${blocker} → ${blocked} was not ${verb === "remove" ? "removed" : "restored"}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function pick<K extends "milestones" | "plan">(priors: ReadonlyMap<string, VoidPrior>, key: K): Map<string, NonNullable<VoidPrior[K]>> {
  const out = new Map<string, NonNullable<VoidPrior[K]>>();
  for (const [id, prior] of priors) if (prior[key] !== undefined) out.set(id, prior[key]!);
  return out;
}

/** What a voided row kept, or null when it kept nothing readable. */
function priorOf(row: Row): VoidPrior | null {
  if (row.void_prior === null) return null;
  try {
    const prior = JSON.parse(row.void_prior) as VoidPrior;
    return typeof prior?.status === "string" ? prior : null;
  } catch {
    return null;
  }
}

function personOnly(what: string, command: string): StapleError {
  return new StapleError("validation", `${what} is the person's call, not an agent's. Tell them what is wrong and why; they do it in the ticket's detail in the web UI, or with ${command}.`, { personOnly: true });
}

function refusal({ root, blockers }: VoidPreview): StapleError {
  const reasons = blockers.map((entry) => `${entry.identifier} "${entry.title}" ${entry.problems.join(", ")}`);
  return new StapleError("validation", `${root.identifier} "${root.title}" cannot be voided: ${reasons.join("; ")}.`, { identifier: root.identifier, blockers });
}
