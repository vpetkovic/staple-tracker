/**
 * Taking back everything one actor wrote in a time window (`design/semantics.md`, "Retracting an
 * actor's work"): what a misbehaving agent left behind, in one reasoned write a person makes.
 *
 * It has no inverse of its own. Each thing the actor wrote is taken back by the one its type has: a
 * record is voided (`void-store.ts`), a scaffold undone (`unscaffold.ts`), a comment retracted, a
 * document reverted or retracted (`document-retraction.ts`). So each comes back on its own
 * afterwards, by its own restore, and nothing here remembers a batch.
 *
 * What a void takes covers what is under it and what is written on it: a record's own children,
 * comments and documents leave with it and come back with it, and are not taken back a second time.
 * What is on the tasks of an undone scaffold leaves with them too, and does not come back: scaffolding
 * again makes the tasks afresh. So a record of theirs under such a task is in the way, not covered.
 *
 * All of it or none. A guard of any one inverse refuses the whole write and names the record. Some
 * guards never lift (a ticket once started is no longer a mistake nobody acted on), so the person
 * may name the records that stand (`except`); each stays, with everything above it, and a scaffold
 * that made one stays whole. The rest is read around them. What no inverse exists for is not in the way: it is `left`, with why, and what
 * the actor changed on work that stands is in `changes`. The two are read apart because they know different things:
 * everything taken back or left is found in replicated rows and revisions, never in `events`, so
 * every device finds the same; `changes` is this device's event log and says so
 * ({@link CHANGES_DISCLOSURE}).
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { unplacedDocuments } from "./cloud/claims.js";
import { writtenSummary } from "./cloud/revision-placement.js";
import { CLASSIFY_KEY, DELIVERED_NOTE_KEY, IDEA_KIND, IMPORT_SOURCE_KEY, SHAPE_PROPOSAL_KEY } from "./plan.js";
import { SCAFFOLD_ORIGIN_KIND, scaffoldGenerationOf } from "./plan-provenance.js";
import { BREAKDOWN_KEY } from "./plan-sections.js";
import { SCAFFOLDED_SUMMARY } from "./plan-store.js";
import type { GateComment, WorkspaceStore } from "./store.js";
import { parseSince } from "./telemetry/read-budget.js";
import { MAX_TREE_DEPTH, StapleError, nowIso, type PersonDecision } from "./types.js";
import type { TakenBeside, UnscaffoldPreview } from "./unscaffold.js";
import { nameOf } from "./unscaffold.js";
import { visibleSql } from "./visibility.js";
import { CONTESTED, type VoidPreview, type VoidSet, type VoidedRecord } from "./void-store.js";

/** Whose work, and when it was written. Both ends are in the window. */
export interface ActorWindow {
  actor: string;
  /** An ISO instant with a zone, or a duration back from now (`90m`, `2h`, `3d`). */
  since: string;
  /** The same. Absent, the window is open: what the actor writes next is in it. */
  until?: string | null;
  /** Records to leave standing, by reference. What is above one stands with it. */
  except?: readonly string[];
}

/** A ticket or an idea, as an item names it. */
interface Named {
  issueId: string;
  identifier: string;
  title: string;
}

/** A record they created: voided, with everything under it. */
export interface RetractedRecordItem extends Named {
  kind: string;
  /** It and everything under it, a parent before its children. */
  records: VoidedRecord[];
  /** Those under it that somebody else created, and that go with it. */
  others: Array<{ identifier: string; title: string; createdBy: string | null }>;
  /** The command that brings it back. */
  restore: string;
}

/** A scaffold they confirmed: undone. */
export interface RetractedScaffoldItem extends Named, Pick<UnscaffoldPreview, "root" | "subIdeas" | "records" | "removes" | "keeps"> {
  /** Its tasks do not come back; scaffolding again makes them afresh. */
  restore: string;
}

export interface RetractedCommentItem extends Named {
  commentId: string;
  at: string;
  /** Its first words. */
  excerpt: string;
  /** Set when it may record a gate decision, which stands whatever becomes of the words. */
  warning: string | null;
  restore: string;
}

export interface RetractedDocumentItem extends Named {
  key: string;
  /** The current revision, theirs. */
  revision: number;
  inverse: "revert" | "retract";
  /** The revision a revert goes back to; null on a retraction. */
  to: number | null;
  toAuthor: string | null;
  restore: string;
}

/** Something on a record that goes which is not theirs from the window. */
export interface HiddenItem extends Named {
  kind: "comment" | "document" | "file";
  /** A comment's first words, a document's key, a file's name. */
  what: string;
  by: string | null;
  at: string;
}

/** Something they wrote in the window that nothing here takes back, and why. */
export interface LeftItem extends Named {
  what: string;
  why: string;
}

/** A record in the way, and what gets past it. */
export interface ActorBlocker {
  identifier: string;
  title: string;
  problems: string[];
  /** Leaving it standing (`except`) clears it. */
  leave: boolean;
  /** What has to happen first, when leaving it standing would not do: what is in the way is not that it goes. */
  needs: string | null;
}

/** What they changed on work that stands, by kind of change and record. */
export interface ActorChange {
  /** The event kind. */
  kind: string;
  /** Null on a change to the workspace itself. */
  identifier: string | null;
  title: string | null;
  count: number;
  /** The newest of them. */
  at: string;
}

export interface ActorRetractionPreview {
  actor: string;
  /** The window as instants, for the confirmation to name the same one. */
  since: string;
  until: string | null;
  /** The records the person left standing, as they are numbered now. */
  except: string[];
  records: RetractedRecordItem[];
  scaffolds: RetractedScaffoldItem[];
  comments: RetractedCommentItem[];
  documents: RetractedDocumentItem[];
  /** Their comments and documents on what is voided: out of sight with it, and back with it. */
  covered: { comments: number; documents: number };
  /** Theirs on the tasks of an undone scaffold, which do not come back: scaffolding again makes them afresh. */
  onTasks: { comments: number; documents: number };
  /** What else is on the records that go, by somebody else or from outside the window: hidden with them. */
  hidden: HiddenItem[];
  /** Why it is refused, by record; empty when all of it may be taken back. */
  blockers: ActorBlocker[];
  /** What the voids take out of the rest of the workspace, as sentences. */
  removes: string[];
  left: LeftItem[];
  /** `items` are the newest {@link CHANGES_LISTED}; `total` counts every change and `groups` every line there would be. */
  changes: { items: ActorChange[]; groups: number; total: number; disclosure: string };
  /** Names this preview: a confirmation that carries it is refused if anything here has changed since. */
  fingerprint: string;
}

export interface ActorRetractionResult extends Omit<ActorRetractionPreview, "blockers" | "fingerprint"> {
  reason: string;
  /** What this machine could not do beside it: a cross-workspace link the hub still holds. */
  warnings: string[];
}

export const CHANGES_LISTED = 100;

export const CHANGES_DISCLOSURE =
  "Read from this device's event log: what was written here, and what a sync repeats here (status moves, claims, releases and dependencies). " +
  "Other edits made on another device, and anything from before this device joined, are not listed.";

/** Written by the plan itself, never by a document write (`PlanStore.assertDocumentWrite`). */
const SYSTEM_KEYS: ReadonlySet<string> = new Set([BREAKDOWN_KEY, SHAPE_PROPOSAL_KEY, CLASSIFY_KEY, IMPORT_SOURCE_KEY, DELIVERED_NOTE_KEY]);

/**
 * Events that are no change to list: what is taken back or left above from its own row, what
 * another event already says, and the measuring of work.
 */
const NOT_A_CHANGE = [
  "issue_created", "idea_captured", "idea_numbered", "idea_scaffolded", "comment_added", "doc_updated", "instructions_changed", "document_reverted", "document_retracted",
  "milestone_joined", "milestone_left", "run_ticket_taken", "run_ticket_recorded",
];
const MEASURING = "attempt_*";
/** What making a record says of the others it touches, in the same instant; a void takes that back with it. */
const OF_A_MAKING = ["blockers_changed", "status_changed"];
/** What a scaffold says of its epic, in the instant it makes the tasks; undoing it takes that back. */
const OF_A_SCAFFOLD = ["idea_promoted", "criteria_changed"];

interface IssueColumns {
  id: string;
  identifier: string;
  title: string;
}

interface Created extends IssueColumns {
  kind: string;
  parent_id: string | null;
  plan_rank: number | null;
  plan_maturity: string | null;
  origin_kind: string;
  origin_id: string | null;
  created_at: string;
  conflicted: number;
}

interface Written extends GateComment, Pick<IssueColumns, "title"> {
  excerpt: string;
  conflicted: number;
}

interface HeadRow extends IssueColumns {
  key: string;
  last: number;
  head: number;
  head_author: string | null;
  head_retracted: number;
  mine: number;
  to_revision: number | null;
  to_author: string | null;
  to_retracted: number | null;
  is_plan: number;
  conflicted: number;
}

/** One scaffold: the topmost record it is undone at, that with the sub-ideas scaffolded under it, and every task they made. */
interface Scaffold {
  id: string;
  records: string[];
  tasks: string[];
}

/** Something on a record that nothing takes back until what it needs is done. */
type Stuck = VoidPreview["blockers"][number] & { needs: string };

/** Everything one write takes, read before any of it is written. */
interface Planned {
  preview: ActorRetractionPreview;
  voids: VoidSet;
  roots: string[];
  beside: TakenBeside;
}

export class ActorRetractionStore {
  constructor(private readonly store: WorkspaceStore) {}

  private get db(): DatabaseSync {
    return this.store.db;
  }

  /** What taking this actor's work back would do, and every reason it may not. Writes nothing. `by` is the person who would, where one is known. */
  preview(window: ActorWindow, by: string | null = null): ActorRetractionPreview {
    this.store.assertLabFlag("retraction");
    return this.plan(this.bounds(window), by).preview;
  }

  /**
   * Take it all back: a person's write, with a reason, for the preview `expect` names. The window
   * is read again inside the write, so what is taken is what was shown or nothing is.
   */
  retract(window: ActorWindow, input: { reason: string; expect: string | null | undefined }, by: string, options: { person?: PersonDecision | null } = {}): ActorRetractionResult {
    const { person } = options;
    const { result, sets } = this.store.journaled(() => {
      this.store.assertLabFlag("retraction");
      const asked = this.bounds(window);
      const reason = input.reason?.trim() ?? "";
      if (!reason) throw new StapleError("validation", "Say what was wrong with it: taking an actor's work back needs a reason.");
      if (!person) {
        throw new StapleError(
          "validation",
          `Taking back what an actor wrote is the person's call, not an agent's. Tell them what is wrong and why; they do it from the actor's name on the Activity tab in the web UI, or with staple retract ${windowWords({ ...asked, except: [...asked.stands.values()] })} --confirm FINGERPRINT --reason "…" --person.`,
          { personOnly: true },
        );
      }
      if (!input.expect) throw new StapleError("validation", "Preview it first, and confirm with the preview's fingerprint: what is taken back is what was shown.", { field: "expect" });
      const { preview, voids, roots, beside } = this.plan(asked, by);
      const { blockers, fingerprint, ...taken } = preview;
      const refused = blockers.map((entry) => `${entry.identifier} "${entry.title}" ${entry.problems.join(", ")}`).join("; ");
      if (input.expect !== fingerprint) {
        throw new StapleError(
          "revision_conflict",
          `Nothing was taken back: something changed since the preview (it is at ${fingerprint}, not ${input.expect}).${refused ? ` It could not be now: ${refused}.` : ""} Preview it again and confirm what it shows now.`,
          { fingerprint, blockers },
        );
      }
      if (refused) throw new StapleError("validation", `Nothing was taken back, because it is all or none and part of it cannot be: ${refused}.`, { blockers });
      if (countItems(preview) === 0) throw new StapleError("validation", `${asked.actor} wrote nothing in that window that can be taken back.`, { actor: asked.actor });

      for (const comment of preview.comments) this.store.retractComment(comment.commentId, { reason, person, acknowledgeGate: true }, by);
      for (const doc of preview.documents) {
        const write = { reason, baseRevision: doc.revision, person };
        if (doc.to === null) this.store.retractDocument(doc.issueId, doc.key, write, by);
        else this.store.revertDocument(doc.issueId, doc.key, doc.to, write, by);
      }
      this.store.voids().writeEach(voids, roots, reason, by, person);
      const undone = preview.scaffolds.map((scaffold) => this.store.unscaffolds().within(scaffold.issueId, { reason }, by, { person }, beside).set);
      return { result: { ...taken, reason, warnings: [] as string[] }, sets: [voids, ...undone] };
    });
    for (const set of sets) this.store.voids().cutCrossLinks(set, result.warnings);
    return result;
  }

  /** The window with its ends as instants and the records it leaves out found. */
  private bounds(window: ActorWindow): Bounds {
    const actor = window.actor?.trim() ?? "";
    if (!actor) throw new StapleError("validation", "Name the actor whose work to take back, as their name stands on it.", { field: "actor" });
    const now = nowIso();
    const since = parseSince(window.since?.trim() || undefined, now, "since");
    if (since === null) throw new StapleError("validation", "Say since when: an ISO-8601 instant with a zone (2026-09-24T09:00:00Z) or a duration (90m, 2h, 3d).", { field: "since" });
    const until = parseSince(window.until?.trim() || undefined, now, "until");
    if (until !== null && until < since) throw new StapleError("validation", `The window ends (${until}) before it starts (${since}).`, { field: "until" });
    // One that two devices disagree on is voided and still in sight, and may be left standing like any other.
    const stands = new Map((window.except ?? []).map((ref) => this.store.writeTarget(ref, { voided: true })).map((issue) => [issue.id, issue.identifier]));
    return { actor, since, until, stands };
  }

  // ---------- what there is ----------

  private plan(window: Bounds, by: string | null): Planned {
    const all = this.created(window);
    const refusedKind = (row: Created): string | null =>
      row.kind !== "milestone" ? null : row.plan_rank !== null ? "a horizon is not voided: remove it in the plan" : "a milestone is not voided: cancel it instead";
    const left: LeftItem[] = all.flatMap((row) => {
      const why = refusedKind(row);
      return why === null ? [] : [{ ...named(row), what: row.plan_rank !== null ? "the horizon" : "the milestone", why }];
    });
    const above = this.ancestors([...window.stands.keys(), ...all.map((row) => row.id)]);
    const mine = all.filter((row) => refusedKind(row) === null);
    const { stands, standing } = this.standing(mine, above, window);
    const members = new Set(standing.flatMap((scaffold) => [...scaffold.records, ...scaffold.tasks]));
    // A scaffold that stands is said once, for all it made.
    for (const row of mine) if (stands.has(row.id) && (!members.has(row.id) || window.stands.has(row.id))) left.push({ ...named(row), what: "the record", why: stands.get(row.id)! });
    const epics = this.store.issuesById(standing.map((scaffold) => scaffold.id));
    for (const { id, tasks, why } of standing) {
      const { identifier, title } = epics.get(id)!;
      left.push({ issueId: id, identifier, title, what: `the scaffold, its ${tasks.length === 1 ? "task" : `${tasks.length} tasks`} and what it wrote on them`, why });
    }
    const created = mine.filter((row) => !stands.has(row.id));

    const scaffolds = this.scaffolds(created, new Set(created.filter((row) => row.origin_kind !== SCAFFOLD_ORIGIN_KIND).map((row) => row.id)), window);
    const undoneTasks = new Set(scaffolds.flatMap((scaffold) => scaffold.tasks));
    const reversed = new Set(created.map((row) => row.id));
    const covered = (row: Created): boolean => above.get(row.id)?.some((id) => reversed.has(id)) ?? false;
    const roots = created.filter((row) => !undoneTasks.has(row.id) && !covered(row)).map((row) => row.id);
    const voids = this.store.voids().gather(roots);
    const voided = new Set([...voids.rows.map((row) => row.id), ...created.filter((row) => !undoneTasks.has(row.id)).map((row) => row.id)]);

    const wrote = this.documents(window, members);
    const planDocuments = wrote.filter((row) => row.key === "plan" && this.stays(row, window.actor) === null).map((row) => row.id);
    const beside: TakenBeside = { records: voided, planDocuments: new Set(planDocuments) };
    const undos = scaffolds.map(({ id }) => ({ id, ...this.store.unscaffolds().gather(id, beside) }));
    const scaffolded = new Set(undos.flatMap((undo) => undo.preview.records.map((record) => record.id)));
    const gone = new Set([...voided, ...scaffolded]);
    const undonePlans = new Set(undos.flatMap((undo) => undo.planDocuments));

    const blockers = new Map<string, ActorBlocker>();
    const refuse = ({ identifier, title, problems }: VoidPreview["blockers"][number], needs: string | null = null) => {
      const entry = blockers.get(identifier) ?? { identifier, title, problems: [], leave: true, needs: null };
      entry.problems.push(...problems.filter((problem) => !entry.problems.includes(problem)));
      if (needs !== null) Object.assign(entry, { leave: false, needs: entry.needs ?? needs });
      blockers.set(identifier, entry);
    };
    const comments = this.commentItems(window, gone, left);
    const documents = this.documentItems(wrote, window.actor, gone, undonePlans, left);
    const unplaced = unplacedDocuments(this.db);
    // What they wrote on a record that stands, or would once it is left standing, and that cannot be taken back.
    const stuck = (id: string): Stuck[] => [
      ...(comments.contested.has(id) ? [{ ...conflicted(comments.contested.get(id)!), needs: SETTLE }] : []),
      ...(documents.on.get(id) ?? []).flatMap((row) => this.stuckDocument(row, unplaced, by)),
    ];
    for (const row of created) if (row.conflicted === 1) refuse(conflicted(row));
    for (const entry of [...voids.blockers, ...undos.flatMap((undo) => undo.preview.blockers)]) refuse(entry);
    for (const { identifier } of [...blockers.values()]) for (const { needs, ...entry } of stuck(this.store.getIssue(identifier).id)) refuse({ ...entry, problems: [] }, needs);
    for (const id of new Set([...comments.contested.keys(), ...documents.on.keys()])) if (!gone.has(id)) for (const { needs, ...entry } of stuck(id)) refuse(entry, needs);

    const scope = undos.flatMap(({ preview: { root, subIdeas } }) => [root, ...subIdeas]);
    const ideasAgain = new Map(scope.flatMap((record) => (record.becomesIdea ? [[record.id, record.number!]] : [])));
    const records = this.recordItems(voids, roots, window.actor, ideasAgain, new Map(created.map((row) => [row.id, row])));
    // What a scaffold made of its epic goes with the undo, or stands with the scaffold.
    const undone = scope.map((record) => record.id);
    /** One count on what is voided for itself, one on what a scaffold's undo takes. */
    const apart = (ids: readonly string[]): [number, number] => [ids.filter((id) => !scaffolded.has(id)).length, ids.filter((id) => scaffolded.has(id)).length];
    const [commentsWith, commentsOnTasks] = apart(comments.covered);
    const [documentsWith, documentsOnTasks] = apart(documents.covered);
    const { lines, ...changes } = this.changes(window, gone, [...undone, ...members], mine.filter((row) => !stands.has(row.id) || (members.has(row.id) && row.origin_kind === SCAFFOLD_ORIGIN_KIND)).map((row) => row.created_at));

    const preview = {
      actor: window.actor,
      since: window.since,
      until: window.until,
      except: [...window.stands.values()],
      records,
      scaffolds: undos.map(({ id, preview: { root, subIdeas, records: tasks, removes, keeps } }) => ({
        issueId: id,
        identifier: nameOf(root),
        title: root.title,
        root,
        subIdeas,
        records: tasks,
        removes,
        keeps,
        restore: `staple idea scaffold ${root.number ?? nameOf(root)}`,
      })),
      comments: comments.items,
      documents: documents.items,
      covered: { comments: commentsWith, documents: documentsWith },
      onTasks: { comments: commentsOnTasks, documents: documentsOnTasks },
      hidden: this.hidden(window, gone),
      blockers: [...blockers.values()],
      removes: voids.removes,
      left,
      changes,
    };
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          window.actor,
          roots,
          voids.fingerprint,
          undos.map((undo) => [undo.id, undo.preview.fingerprint]),
          preview.comments.map((comment) => [comment.commentId, comment.warning]),
          preview.documents.map((doc) => [doc.issueId, doc.key, doc.revision, doc.to]),
          this.contents([...gone, ...undone]),
          preview.blockers,
          left,
          lines,
        ]),
      )
      .digest("hex")
      .slice(0, 16);
    return { preview: { ...preview, fingerprint }, voids, roots, beside };
  }

  /**
   * Everything these records hold, whoever wrote it: the records as they stand, their comments, the
   * head of each document, their files, the marks on their criteria and the reviews recorded on them. What the counts and lists of a preview say of them follows
   * from this and the window, so the fingerprint names this and not those.
   */
  private contents(ids: readonly string[]): unknown[] {
    const list = JSON.stringify(ids);
    const on = "IN (SELECT value FROM json_each(?))";
    return [
      this.store.stmt(`SELECT id, status_version, updated_at FROM issues WHERE id ${on} ORDER BY id`).all(list),
      this.store.stmt(`SELECT id FROM comments WHERE issue_id ${on} AND deleted_at IS NULL ORDER BY id`).all(list),
      this.store.stmt(`SELECT issue_id, key, current_revision FROM documents WHERE issue_id ${on} ORDER BY issue_id, key`).all(list),
      this.store.stmt(`SELECT id FROM attachments WHERE issue_id ${on} ORDER BY id`).all(list),
      this.store.stmt(`SELECT milestone_id, position, verdict, marked_at FROM milestone_criterion_marks WHERE milestone_id ${on} ORDER BY milestone_id, position`).all(list),
      this.store.stmt(`SELECT id FROM flow_records WHERE issue_id ${on} ORDER BY id`).all(list),
    ];
  }

  /** What is on these records and is not theirs from the window, record by record. A document counts when somebody else, or they at another time, wrote any of it. */
  private hidden(window: Bounds, gone: ReadonlySet<string>): HiddenItem[] {
    const other = (alias: string): string => `${alias}.issue_id IN (SELECT value FROM json_each(:gone)) AND NOT (${alias}.author IS :actor AND ${alias}.created_at >= :since AND (:until IS NULL OR ${alias}.created_at <= :until))`;
    const found = this.store.stmt(`SELECT i.id AS issueId, i.identifier, i.title, x.kind, x.what, x.by, x.at FROM (
          SELECT c.issue_id, 'comment' AS kind, substr(c.body, 1, 120) AS what, c.author AS by, c.created_at AS at, c.rowid AS place FROM comments c WHERE ${other("c")} AND c.deleted_at IS NULL
          UNION ALL
          SELECT r.issue_id, 'document', r.key, r.author, r.created_at, 0 FROM document_revisions r
            JOIN (SELECT r.issue_id, r.key, MAX(r.revision) AS revision FROM document_revisions r WHERE ${other("r")} AND r.retracted = 0 GROUP BY r.issue_id, r.key) n
              ON n.issue_id = r.issue_id AND n.key = r.key AND n.revision = r.revision
            JOIN documents d ON d.issue_id = r.issue_id AND d.key = r.key
            JOIN document_revisions h ON h.issue_id = d.issue_id AND h.key = d.key AND h.revision = d.current_revision AND h.retracted = 0
          UNION ALL
          SELECT a.issue_id, 'file', a.filename, a.author, a.created_at, a.rowid FROM attachments a WHERE ${other("a")}
        ) x JOIN issues i ON i.id = x.issue_id ORDER BY i.created_at, i.rowid, x.kind, x.at, x.place, x.what`)
      .all({ gone: JSON.stringify([...gone]), actor: window.actor, since: window.since, until: window.until }) as unknown as HiddenItem[];
    return found.map((row) => ({ ...row }));
  }

  /** Every record they created in the window that is still there, oldest first. */
  private created(window: Bounds): Created[] {
    return this.store.stmt(`SELECT id, identifier, title, kind, parent_id, plan_rank, plan_maturity, origin_kind, origin_id, created_at, voided_at IS NOT NULL AS conflicted FROM issues
        WHERE created_by = ? AND ${within("issues")} AND ${visibleSql(this.db)} ORDER BY created_at, rowid`)
      .all(window.actor, window.since, window.until, window.until) as unknown as Created[];
  }

  /** Every record above each of these, nearest first. */
  private ancestors(ids: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const found = this.store.stmt(`WITH RECURSIVE up(id, above, depth) AS (
          SELECT id, parent_id, 1 FROM issues WHERE parent_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))
          UNION ALL SELECT up.id, i.parent_id, up.depth + 1 FROM up JOIN issues i ON i.id = up.above WHERE i.parent_id IS NOT NULL AND up.depth < ?)
        SELECT id, above FROM up ORDER BY depth`)
      .all(JSON.stringify(ids), MAX_TREE_DEPTH) as Array<{ id: string; above: string }>;
    for (const { id, above } of found) out.set(id, [...(out.get(id) ?? []), above]);
    return out;
  }

  /**
   * What the person left standing, with why, by id: each record they named, everything above it, and
   * each scaffold of theirs that made or holds one, whole. A scaffold is one thing they confirmed, so
   * it is undone or it stands; and a task of it stands wherever it was moved, under what it sits now.
   */
  private standing(mine: readonly Created[], above: ReadonlyMap<string, readonly string[]>, window: Bounds): { stands: Map<string, string>; standing: Array<Scaffold & { why: string }> } {
    const stands = new Map([...window.stands.keys()].map((id) => [id, "you left it standing"]));
    /** The record the person named that each of these stands for. */
    const cause = new Map(window.stands);
    const hold = (id: string, identifier: string, why: string) => {
      if (stands.has(id)) return;
      stands.set(id, why);
      cause.set(id, identifier);
    };
    for (const [id, identifier] of window.stands) for (const over of above.get(id) ?? []) hold(over, identifier, `you left ${identifier} standing, which is under it`);
    const standing: Array<Scaffold & { why: string }> = [];
    while (stands.size > 0) {
      const held = new Set(standing.flatMap((scaffold) => scaffold.tasks));
      // Whatever else would go: a scaffold of an idea they captured stands like any other.
      const next = this.scaffolds(mine.filter((row) => !held.has(row.id)), new Set(), window).find((scaffold) => [...scaffold.tasks, ...scaffold.records].some((id) => stands.has(id)));
      if (next === undefined) break;
      const hit = [...next.tasks, ...next.records].find((id) => stands.has(id))!;
      const identifier = cause.get(hit)!;
      const why = hit === next.id && window.stands.has(hit) ? "you left it standing" : `you left ${identifier} standing, ${next.tasks.includes(hit) && window.stands.has(hit) ? "which it made" : "which is under it"}`;
      standing.push({ ...next, why });
      // Its epics may be somebody else's, under a record of theirs, and its tasks moved elsewhere: what is above any of it stands.
      const over = this.ancestors([...next.records, ...next.tasks]);
      for (const id of [...next.records, ...next.tasks]) hold(id, identifier, why);
      for (const id of next.records) for (const higher of over.get(id) ?? []) hold(higher, identifier, `you left ${identifier} standing, and its scaffold is under it`);
      for (const id of next.tasks) for (const higher of over.get(id) ?? []) hold(higher, identifier, `you left ${identifier} standing, and a task of the same scaffold is under it`);
    }
    return { stands, standing };
  }

  /**
   * The scaffolds they confirmed in the window, by the topmost record each is undone at. Told by the
   * tasks: a scaffold makes them all as the one who confirmed it, so it is theirs when every task of
   * the idea's current scaffold is, and theirs from the window. One task that is not (a row added
   * since and scaffolded by somebody else) leaves the scaffold standing, and their own tasks are
   * voided one by one.
   *
   * An epic that has no task of its own, above sub-ideas scaffolded with it, is told by the plan
   * document that scaffold wrote on it. `direct` are the records voided for themselves.
   */
  private scaffolds(created: readonly Created[], direct: ReadonlySet<string>, window: Bounds): Scaffold[] {
    const ideas = new Set(created.flatMap((row) => (row.origin_kind === SCAFFOLD_ORIGIN_KIND ? [ideaOf(row.origin_id)] : [])));
    if (ideas.size === 0) return [];

    // Every plan record, not only these ideas: an epic above one of them may have been scaffolded with it.
    const plans = new Map(
      (this.store.stmt("SELECT id, parent_id, kind, COALESCE(scaffold_generation, 0) AS generation, scaffold_promoted FROM issues WHERE plan_maturity IS NOT NULL")
        .all() as Array<{ id: string; parent_id: string | null; kind: string; generation: number; scaffold_promoted: number | null }>).map((row) => [row.id, row]),
    );
    // One of theirs that was voided since still says whose the scaffold was.
    const made = new Map<string, Array<{ id: string; theirs: number }>>();
    for (const task of this.store.stmt(`SELECT id, origin_id, (created_by IS ? AND ${within("issues")}) AS theirs FROM issues WHERE origin_kind = ?`)
      .all(window.actor, window.since, window.until, window.until, SCAFFOLD_ORIGIN_KIND) as Array<{ id: string; origin_id: string | null; theirs: number }>) {
      const idea = ideaOf(task.origin_id);
      if (plans.get(idea)?.generation === scaffoldGenerationOf(task.origin_id)) made.set(idea, [...(made.get(idea) ?? []), task]);
    }
    const wrote = new Set(
      (this.store.stmt(`SELECT issue_id AS id, change_summary FROM document_revisions r WHERE key = 'plan' AND author = ? AND ${within("r")}`)
        .all(window.actor, window.since, window.until, window.until) as Array<{ id: string; change_summary: string | null }>)
        .filter((row) => writtenSummary(row.change_summary)?.startsWith(SCAFFOLDED_SUMMARY))
        .map((row) => row.id),
    );
    const beside: TakenBeside = { records: direct, planDocuments: new Set() };
    const confirmed = (id: string): boolean => (made.has(id) ? made.get(id)!.every((task) => task.theirs === 1) : wrote.has(id));
    const undoes = (id: string): Scaffold | null => {
      const { records, tasks } = this.store.unscaffolds().scope(id, beside);
      return records.every((record) => plans.get(record)?.kind === IDEA_KIND || confirmed(record)) ? { id, records, tasks } : null;
    };
    const lineage = (id: string): string[] => {
      const out: string[] = [];
      for (let at = plans.get(id); at !== undefined && out.length <= MAX_TREE_DEPTH; at = at.parent_id === null ? undefined : plans.get(at.parent_id)) out.push(at.id);
      return out;
    };

    const roots = new Map<string, Scaffold>();
    for (const idea of ideas) {
      const line = lineage(idea);
      // Voided with the record they created above it, or itself one: no scaffold left to undo.
      if (line.length === 0 || line.some((id) => direct.has(id))) continue;
      if ([...roots.values()].some((scaffold) => scaffold.records.includes(idea))) continue;
      let top: Scaffold | null = null;
      for (const id of line) {
        if (id !== idea && plans.get(id)!.scaffold_promoted !== 1) break;
        const scaffold = undoes(id);
        if (scaffold === null) break;
        top = scaffold;
      }
      if (top !== null) {
        for (const id of roots.keys()) if (top.records.includes(id)) roots.delete(id);
        roots.set(top.id, top);
      }
    }
    return [...roots.values()];
  }

  /** `ideasAgain` are the epics the same write returns to being ideas, by their number: such a one holds no ticket until it is scaffolded again. */
  private recordItems(voids: VoidSet, roots: readonly string[], actor: string, ideasAgain: ReadonlyMap<string, string>, created: ReadonlyMap<string, Created>): RetractedRecordItem[] {
    const creators = new Map(
      (this.store.stmt("SELECT id, created_by FROM issues WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(voids.rows.map((row) => row.id))) as Array<{ id: string; created_by: string | null }>)
        .map((row) => [row.id, row.created_by]),
    );
    const wait = (row: { id: string; parent_id: string | null }): string => {
      const idea = row.parent_id === null || created.get(row.id)?.plan_maturity !== null ? undefined : ideasAgain.get(row.parent_id);
      return idea === undefined ? "" : `staple idea scaffold ${idea}, then `;
    };
    const items = new Map<string, RetractedRecordItem>();
    const holder = new Map<string, string>();
    voids.rows.forEach((row, index) => {
      const root = roots.includes(row.id) ? row.id : holder.get(row.parent_id!)!;
      holder.set(row.id, root);
      if (root === row.id) items.set(root, { ...named(row), kind: row.kind, records: [], others: [], restore: `${wait(row)}staple void restore ${row.identifier} --person` });
      const item = items.get(root)!;
      item.records.push(voids.records[index]!);
      const createdBy = creators.get(row.id) ?? null;
      if (createdBy !== actor) item.others.push({ identifier: row.identifier, title: row.title, createdBy });
    });
    return [...items.values()];
  }

  private commentItems(window: Bounds, gone: ReadonlySet<string>, left: LeftItem[]): { items: RetractedCommentItem[]; covered: string[]; contested: Map<string, { identifier: string; title: string }> } {
    const rows = this.store.stmt(`SELECT c.id, c.issue_id, c.author, c.created_at, c.idempotency_key, substr(c.body, 1, 120) AS excerpt,
             i.identifier, i.title, i.gate_state, i.gate_resolved_at, i.gate_resolved_by, i.voided_at IS NOT NULL AS conflicted
        FROM comments c JOIN issues i ON i.id = c.issue_id
        WHERE c.author = ? AND ${within("c")} AND c.deleted_at IS NULL AND ${visibleSql(this.db, "i")} ORDER BY c.created_at, c.rowid`)
      .all(window.actor, window.since, window.until, window.until) as unknown as Written[];
    const standing = rows.filter((row) => !gone.has(row.issue_id));
    const gates = this.store.gateStanding(rows);
    const contested = new Map(rows.filter((row) => row.conflicted === 1 && gates.get(row.id) !== "decision").map((row) => [row.issue_id, { identifier: row.identifier, title: row.title }]));
    const items: RetractedCommentItem[] = [];
    for (const row of standing) {
      const issue = { issueId: row.issue_id, identifier: row.identifier, title: row.title };
      if (gates.get(row.id) === "decision") {
        left.push({ ...issue, what: `the comment "${row.excerpt}"`, why: "it records a gate decision, which would stand without its words: decide the gate again instead" });
      } else if (row.conflicted === 0) {
        items.push({
          ...issue,
          commentId: row.id,
          at: row.created_at,
          excerpt: row.excerpt,
          warning: gates.has(row.id) ? "it may record a gate decision, which stands" : null,
          restore: `staple comment restore ${row.id} --person`,
        });
      }
    }
    return { items, covered: rows.filter((row) => gone.has(row.issue_id)).map((row) => row.issue_id), contested };
  }

  /**
   * Each document they wrote a revision of in the window: its head, and where taking theirs out
   * goes back to, the newest revision that is not one of these. That is what somebody else last
   * wrote, or what they wrote themselves before the window, which nobody asked to take back. What a
   * scaffold wrote on `members`, the records of one that stands, stands with it and is none of these.
   */
  private documents(window: Bounds, members: ReadonlySet<string>): HeadRow[] {
    const theirs = `r.author IS :actor AND ${NAMED_WINDOW} AND NOT (r.issue_id IN (SELECT value FROM json_each(:members)) AND COALESCE(r.change_summary, '') LIKE '${SCAFFOLDED_SUMMARY}%')`;
    return this.store.stmt(`WITH mine AS (
          SELECT issue_id, key, MAX(revision) AS last FROM document_revisions r WHERE ${theirs} GROUP BY issue_id, key),
        back AS (
          SELECT m.issue_id, m.key, MAX(r.revision) AS revision FROM mine m JOIN document_revisions r ON r.issue_id = m.issue_id AND r.key = m.key
           WHERE NOT (${theirs}) GROUP BY m.issue_id, m.key)
        SELECT i.id, i.identifier, i.title, m.key, m.last AS mine, h.revision AS head, h.author AS head_author, h.retracted AS head_retracted,
               t.revision AS to_revision, t.author AS to_author, t.retracted AS to_retracted,
               i.plan_maturity IS NOT NULL AS is_plan, i.voided_at IS NOT NULL AS conflicted
          FROM mine m
          JOIN issues i ON i.id = m.issue_id
          JOIN documents d ON d.issue_id = m.issue_id AND d.key = m.key
          JOIN document_revisions h ON h.issue_id = d.issue_id AND h.key = d.key AND h.revision = d.current_revision
          LEFT JOIN back b ON b.issue_id = m.issue_id AND b.key = m.key
          LEFT JOIN document_revisions t ON t.issue_id = b.issue_id AND t.key = b.key AND t.revision = b.revision
         WHERE ${visibleSql(this.db, "i")} ORDER BY i.created_at, i.rowid, m.key`)
      .all({ actor: window.actor, since: window.since, until: window.until, members: JSON.stringify([...members]) }) as unknown as HeadRow[];
  }

  private documentItems(rows: readonly HeadRow[], actor: string, gone: ReadonlySet<string>, undonePlans: ReadonlySet<string>, left: LeftItem[]): { items: RetractedDocumentItem[]; covered: string[]; on: Map<string, HeadRow[]> } {
    const standing = rows.filter((row) => !gone.has(row.id) && !(row.key === "plan" && undonePlans.has(row.id)));
    const on = new Map<string, HeadRow[]>();
    for (const row of rows) if (this.stays(row, actor) === null && !(row.key === "plan" && undonePlans.has(row.id))) on.set(row.id, [...(on.get(row.id) ?? []), row]);
    const items: RetractedDocumentItem[] = [];
    for (const row of standing) {
      const issue = named(row);
      const why = this.stays(row, actor);
      if (why !== null) {
        left.push({ ...issue, what: `the document ${row.key}, revision ${row.mine}`, why });
        continue;
      }
      if (row.conflicted === 1) continue;
      const to = backTo(row);
      items.push({
        ...issue,
        key: row.key,
        revision: row.head,
        inverse: to === null ? "retract" : "revert",
        to,
        toAuthor: to === null ? null : row.to_author,
        restore: to === null ? `staple doc ${row.identifier} ${row.key} --restore --person` : `staple doc ${row.identifier} ${row.key} --revert ${row.head} --reason "…" --person`,
      });
    }
    return { items, covered: rows.filter((row) => gone.has(row.id)).map((row) => row.id), on };
  }

  /** Why one of their documents cannot be taken back now, and what has to happen first; nothing when it can. */
  private stuckDocument(row: HeadRow, unplaced: ReadonlySet<string>, by: string | null): Stuck[] {
    if (row.conflicted === 1) return [{ ...conflicted(row), needs: SETTLE }];
    // Only a plan's own keys, and a revision still on its way through a sync, have more to say.
    if (row.is_plan === 0 && !unplaced.has(`${row.id}/${row.key}`)) return [];
    const refusal = this.store.takeBackRefusal(row.id, row.key, backTo(row), by);
    if (refusal === null) return [];
    return [
      {
        identifier: row.identifier,
        title: row.title,
        problems: [`its document ${row.key} cannot be taken back: ${refusal.message}`],
        needs: refusal.detail?.syncFirst === true ? "sync (staple cloud sync)" : `change its document ${row.key} by hand, once ${row.identifier} takes edits`,
      },
    ];
  }

  /** Why a document they wrote on stays as it reads now, or null when it may be taken back. */
  private stays(row: HeadRow, actor: string): string | null {
    if (row.is_plan === 1 && SYSTEM_KEYS.has(row.key)) return "the plan writes this document itself, so it is changed in the plan";
    if (row.head !== row.mine) {
      if (row.head_author === actor) return `${actor} wrote revision ${row.head} after the window`;
      return `${row.head_author ?? "somebody"} wrote revision ${row.head} since: it may build on this one`;
    }
    return row.head_retracted === 1 ? "that revision retracted it: restore it to bring it back" : null;
  }

  /**
   * What else they did, out of this device's event log, by kind and record. Leaves out what is on a
   * record that goes, and what the making of one did to others, which shares its instant and is taken
   * back with it: a dependency it was given, and the promotion of an epic whose scaffold is undone.
   */
  private changes(window: Bounds, gone: ReadonlySet<string>, undone: readonly string[], instants: readonly string[]): ActorRetractionPreview["changes"] & { lines: unknown[] } {
    const rows = this.store.stmt(`SELECT e.kind, i.identifier, i.title, COUNT(*) AS count, MAX(e.created_at) AS at
        FROM events e LEFT JOIN issues i ON i.id = e.issue_id
        WHERE e.actor = ? AND ${within("e")} AND e.kind NOT IN (SELECT value FROM json_each(?)) AND e.kind NOT GLOB '${MEASURING}'
          AND (e.issue_id IS NULL OR e.issue_id NOT IN (SELECT value FROM json_each(?)))
          AND NOT (e.created_at IN (SELECT value FROM json_each(?)) AND (e.kind IN (SELECT value FROM json_each(?))
            OR (e.kind IN (SELECT value FROM json_each(?)) AND e.issue_id IN (SELECT value FROM json_each(?)))))
          AND (i.id IS NULL OR ${visibleSql(this.db, "i")})
        GROUP BY e.kind, e.issue_id ORDER BY at DESC, e.kind, i.identifier`)
      .all(window.actor, window.since, window.until, window.until, JSON.stringify(NOT_A_CHANGE), JSON.stringify([...gone]),
        JSON.stringify([...new Set(instants)]), JSON.stringify(OF_A_MAKING), JSON.stringify(OF_A_SCAFFOLD), JSON.stringify(undone)) as unknown as ActorChange[];
    return {
      items: rows.slice(0, CHANGES_LISTED).map((row) => ({ ...row })),
      groups: rows.length,
      total: rows.reduce((sum, row) => sum + Number(row.count), 0),
      disclosure: CHANGES_DISCLOSURE,
      lines: rows.map((row) => [row.kind, row.identifier, row.count, row.at]),
    };
  }
}

/** The window once its ends are instants. */
interface Bounds {
  actor: string;
  since: string;
  until: string | null;
  /** The records to leave standing: number by id. */
  stands: ReadonlyMap<string, string>;
}

const within = (alias: string): string => `${alias}.created_at >= ? AND (? IS NULL OR ${alias}.created_at <= ?)`;
const NAMED_WINDOW = "r.created_at >= :since AND (:until IS NULL OR r.created_at <= :until)";

const named = (row: IssueColumns): Named => ({ issueId: row.id, identifier: row.identifier, title: row.title });
const ideaOf = (originId: string | null): string => (originId ?? "").split("/", 1)[0]!;
/** The revision a document goes back to; null when it is retracted instead. */
const backTo = (row: HeadRow): number | null => (row.to_revision === null || row.to_retracted === 1 ? null : row.to_revision);
const SETTLE = "settle which device was right (staple doctor says how)";
const conflicted = (row: { identifier: string; title: string }): VoidPreview["blockers"][number] => ({
  identifier: row.identifier,
  title: row.title,
  problems: [CONTESTED],
});

/** How many things one confirmation takes back. */
export const countItems = (preview: Pick<ActorRetractionPreview, "records" | "scaffolds" | "comments" | "documents">): number =>
  preview.records.length + preview.scaffolds.length + preview.comments.length + preview.documents.length;

/** A name as a shell takes it. */
const quoted = (text: string): string => (/^[\w.@:/+-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

/** The window as the CLI takes it. */
export const windowWords = ({ actor, since, until, except }: Pick<ActorRetractionPreview, "actor" | "since" | "until" | "except">): string =>
  `--actor ${quoted(actor)} --since ${since}${until === null ? "" : ` --until ${until}`}${except.length === 0 ? "" : ` --except ${except.join(",")}`}`;
