/**
 * Undoing a scaffold made by mistake (design/plan.md, "Undoing a scaffold").
 *
 * Scaffold turns an idea into an epic with a task per breakdown row. Undone, every task it made is
 * voided (`void-store.ts`), the plan document and the acceptance criteria it wrote are taken back
 * while they still say what it wrote, and the epic is the idea it was, under the idea number it
 * kept. Its sub-ideas scaffolded under it as child epics are undone with it. One write, a
 * person's, with a reason; the plan itself is untouched, so it can be corrected and scaffolded
 * again.
 *
 * Nothing brings the voided tasks back: scaffolding again makes them afresh from the breakdown.
 * `issues.scaffold_generation` counts how often a record's scaffold was undone, and the tasks'
 * ids and origins carry it (`plan-provenance.ts`), so the new ones never contend with the old.
 *
 * Only a record Scaffold itself promoted goes back to being an idea (`issues.scaffold_promoted`).
 * One a person promoted, or one scaffolded before that was recorded, stays an epic and loses its
 * tasks only. Everything read here is in replicated columns and revisions, never in `events`, so
 * any device can undo what another one scaffolded.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writtenSummary } from "./cloud/revision-placement.js";
import { isIdeaNumber } from "./idea-numbers.js";
import type { CriterionMarkValue } from "./milestone-goal.js";
import { heldMarks } from "./milestone-marks.js";
import { IDEA_KIND, displayRef } from "./plan.js";
import { planLinksOf } from "./plan-links.js";
import { SCAFFOLD_ORIGIN_KIND, returnsToIdea, scaffoldScope, scaffoldTaskId } from "./plan-provenance.js";
import { readSection, SECTION_KEYS } from "./plan-sections.js";
import { SCAFFOLDED_SUMMARY, scaffoldedCriteriaSummary } from "./plan-store.js";
import type { WorkspaceStore } from "./store.js";
import { MAX_TREE_DEPTH, StapleError, type PersonDecision } from "./types.js";
import { visibleSql } from "./visibility.js";
import type { VoidPreview, VoidSet, VoidedRecord } from "./void-store.js";

const PLAN_KEY = "plan";

/** One record whose scaffold is undone: the idea asked about, or a sub-idea scaffolded under it. */
export interface UnscaffoldedRecord {
  id: string;
  title: string;
  /** Its ticket number before; null on an idea that holds none. */
  identifier: string | null;
  /** Its permanent idea number, which it goes back to. */
  number: string | null;
  /** Scaffold made it an epic, so it goes back to being an idea. */
  becomesIdea: boolean;
}

export interface UnscaffoldPreview {
  root: UnscaffoldedRecord;
  /** The sub-ideas scaffolded under it as child epics, undone with it. */
  subIdeas: UnscaffoldedRecord[];
  /** Every task the scaffolds made, voided. */
  records: VoidedRecord[];
  /** Why it is refused, by record; empty when it may be undone. */
  blockers: VoidPreview["blockers"];
  /** What else goes, as sentences: the documents and criteria the scaffold wrote, and what named its work elsewhere. */
  removes: string[];
  /** What the scaffold touched and this leaves, as sentences, each with why. */
  keeps: string[];
  /** Names this preview: an undo that carries it is refused if anything here has changed since. */
  fingerprint: string;
}

export interface UnscaffoldResult extends Omit<UnscaffoldPreview, "blockers" | "fingerprint"> {
  reason: string;
  /** What this machine could not do beside it: a cross-workspace link the hub still holds. */
  warnings: string[];
}

export interface UnscaffoldOptions {
  person?: PersonDecision | null;
}

interface Row {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  status_version: number;
  parent_id: string | null;
  origin_kind: string;
  origin_id: string | null;
  acceptance_criteria: string | null;
  pickup_hold: string | null;
  flow_id: string | null;
  voided_at: string | null;
  plan_maturity: string | null;
  plan_idea_number: string | null;
  scaffold_generation: number | null;
  scaffold_promoted: number | null;
}

/** One record in scope, with what the scaffold wrote on it that still stands. */
interface Scaffolded {
  row: Row;
  becomesIdea: boolean;
  /** The plan document's head revision, when it is the scaffold's own text. */
  planRevision: number | null;
  /** Its acceptance criteria: the scaffold's and unchanged, somebody else's, or nothing records whose. */
  criteria: "none" | "scaffolded" | "changed" | "unrecorded";
  /** The marks on its criteria, which go with them. */
  marks: ReadonlyMap<number, CriterionMarkValue>;
}

/** What the write that undoes a scaffold takes beside it (`actor-retraction.ts`): it stands in no undo's way, and stays in no preview. */
export interface TakenBeside {
  /** Records it voids for themselves. One under a task the scaffold made is still in the undo's way. */
  readonly records: ReadonlySet<string>;
  /** Records whose plan document it takes back. */
  readonly planDocuments: ReadonlySet<string>;
}

const NOTHING_BESIDE: TakenBeside = { records: new Set(), planDocuments: new Set() };

/** An undo asked for as part of a larger write. */
export interface GatheredUndo {
  preview: UnscaffoldPreview;
  /** Records whose plan document the undo itself takes back. */
  planDocuments: string[];
}

interface Planned {
  scope: Scaffolded[];
  set: VoidSet;
  preview: UnscaffoldPreview;
}

export class UnscaffoldStore {
  constructor(private readonly store: WorkspaceStore) {}

  private get db(): DatabaseSync {
    return this.store.db;
  }

  /** What undoing this record's scaffold would take, and every reason it may not. Writes nothing. */
  preview(ref: string): UnscaffoldPreview {
    this.store.assertLabFlag("retraction");
    return this.plan(ref).preview;
  }

  /** Undo it: a person's write, with a reason. `expect` is the fingerprint of the preview they confirmed. */
  unscaffold(ref: string, input: { reason: string; expect?: string | null }, actor: string | null, options: UnscaffoldOptions = {}): UnscaffoldResult {
    const { result, set } = this.within(ref, input, actor, options);
    this.store.voids().cutCrossLinks(set, result.warnings);
    return result;
  }

  /** What one undo reaches: the idea asked about with the sub-ideas scaffolded under it, and every task those made, wherever it was moved. */
  scope(id: string, beside: TakenBeside = NOTHING_BESIDE): { records: string[]; tasks: string[] } {
    const records = this.scopeOf(this.row(id), beside).records.map((row) => row.id);
    return { records, tasks: [...new Set(records.flatMap((record) => this.tasksOf(record, beside)).map((task) => task.id))] };
  }

  /** What the undo would take beside what the same write takes elsewhere. Writes nothing. */
  gather(id: string, beside: TakenBeside): GatheredUndo {
    const { scope, preview } = this.plan(id, beside);
    return { preview, planDocuments: scope.filter((entry) => entry.planRevision !== null).map((entry) => entry.row.id) };
  }

  /**
   * The undo's own write, which may be part of a larger one. What the set held in the hub, another
   * database, is the caller's to cut (`VoidStore.cutCrossLinks`) once its write is in.
   */
  within(
    ref: string,
    input: { reason: string; expect?: string | null },
    actor: string | null,
    { person }: UnscaffoldOptions,
    beside: TakenBeside = NOTHING_BESIDE,
  ): { result: UnscaffoldResult; set: VoidSet } {
    return this.store.journaled(() => {
      this.store.assertLabFlag("retraction");
      const reason = input.reason?.trim() ?? "";
      if (!reason) throw new StapleError("validation", "Say what was wrong with it: undoing a scaffold needs a reason.");
      if (!person) {
        throw new StapleError(
          "validation",
          `Undoing a scaffold is the person's call, not an agent's. Tell them what is wrong and why; they do it in the ${"⋯"} menu of the epic in the web UI, or with staple idea unscaffold ${ref.trim()} --reason "…" --person.`,
          { personOnly: true },
        );
      }
      const { scope, set, preview } = this.plan(ref, beside);
      const { blockers, fingerprint, ...undone } = preview;
      if (input.expect === "") throw new StapleError("validation", "The preview's fingerprint is empty. Preview it, and confirm with the fingerprint that names what was shown.", { field: "expect" });
      const subject = `${nameOf(preview.root)} "${preview.root.title}"`;
      if (blockers.length > 0) {
        const reasons = blockers.map((entry) => `${entry.identifier} "${entry.title}" ${entry.problems.join(", ")}`);
        throw new StapleError("validation", `The scaffold of ${subject} cannot be undone: ${reasons.join("; ")}.`, { identifier: nameOf(preview.root), blockers });
      }
      if (input.expect != null && input.expect !== fingerprint) {
        throw new StapleError(
          "revision_conflict",
          `Not undone: what it would take changed since the preview (it is at ${fingerprint}, not ${input.expect}). Preview ${nameOf(preview.root)} again and confirm what it shows now.`,
          { fingerprint },
        );
      }
      const root = preview.root.becomesIdea ? preview.root.number! : nameOf(preview.root);
      for (const { row, becomesIdea, planRevision, criteria } of scope) {
        if (planRevision !== null) this.store.retractDocument(row.id, PLAN_KEY, { reason, baseRevision: planRevision, person }, actor);
        this.store.undoScaffold(row.id, { toIdea: becomesIdea, clearAcceptance: criteria === "scaffolded", event: { reason, root, rootId: preview.root.id, tasks: preview.records.length, via: person.via } }, actor);
      }
      this.store.voids().write(set, { id: preview.root.id, identifier: root }, reason, actor, person);
      return { result: { ...undone, reason, warnings: [] as string[] }, set };
    });
  }

  private scopeOf(asked: Row, beside: TakenBeside): ReturnType<typeof scaffoldScope<Row>> {
    return scaffoldScope(asked, {
      childrenOf: (id) => this.childrenOf(id, beside),
      hasTasks: (id) => this.tasksOf(id, beside).length > 0,
      hasRows: (id) => this.store.stmt("SELECT 1 AS hit FROM plan_rows WHERE idea_id = ? LIMIT 1").get(id) !== undefined,
    });
  }

  private plan(ref: string, beside: TakenBeside = NOTHING_BESIDE): Planned {
    this.store.plan().assertEnabled();
    const asked = this.row(this.store.writeTarget(ref).id);
    if (asked.plan_maturity === null) {
      throw new StapleError("validation", `${asked.identifier} "${asked.title}" is not part of the plan, so no scaffold made it. A ticket filed by mistake is voided: staple void ${asked.identifier}.`, { identifier: asked.identifier });
    }
    const blockers = new Map<string, { identifier: string; title: string; problems: string[] }>();
    const refuse = (row: Pick<Row, "identifier" | "title">, problem: string) => {
      const entry = blockers.get(row.identifier) ?? { identifier: row.identifier, title: row.title, problems: [] };
      entry.problems.push(problem);
      blockers.set(row.identifier, entry);
    };

    const { records, strays, undoable } = this.scopeOf(asked, beside);
    const scope = records.map((row) => this.scaffolded(row));
    const made = new Map(records.flatMap((row) => this.tasksOf(row.id, beside)).map((task) => [task.id, task]));
    if (!undoable) {
      throw new StapleError("validation", `${displayRef(asked)} has no scaffold to undo: ${asked.kind === IDEA_KIND ? "it is an idea that made no tasks" : "Scaffold did not make it an epic, and no task under it came from its breakdown"}.`, { identifier: asked.identifier });
    }
    // A task moved out from under its epic since is still the scaffold's; one somebody added is theirs.
    for (const row of strays) if (!made.has(row.id)) refuse(row, `is under ${nameIn(scope, row.parent_id)} and the scaffold did not make it (move it out or void it first)`);
    for (const row of this.addedUnder(made)) refuse(row, "was added under a task the scaffold made (move it out or void it first)");
    for (const entry of scope) for (const problem of this.problems(entry)) refuse(entry.row, problem);

    const going = scope.filter((entry) => entry.becomesIdea).map((entry) => entry.row.id);
    const set = this.store.voids().gather([...made.keys()], going);
    for (const { identifier, title, problems } of set.blockers) for (const problem of problems) refuse({ identifier, title }, problem);

    const [root, ...subIdeas] = scope.map(({ row, becomesIdea }) => ({
      id: row.id,
      title: row.title,
      identifier: isIdeaNumber(row.identifier) ? null : row.identifier,
      number: numberOf(row),
      becomesIdea,
    }));
    const removes = [
      ...scope.flatMap(({ row, planRevision, criteria, marks }) => {
        const written = [planRevision === null ? null : "plan document", criteria === "scaffolded" ? "acceptance criteria" : null].filter((part) => part !== null);
        return written.length === 0 ? [] : [`${name(row)} loses the ${written.join(" and ")} the scaffold wrote${criteria === "scaffolded" && marks.size > 0 ? ", with the marks on them" : ""}`];
      }),
      ...set.removes,
    ];
    const keeps = scope.flatMap((entry) => this.kept(entry, beside));
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([set.fingerprint, scope.map(({ row, becomesIdea, planRevision, criteria, marks }) => [row.id, row.identifier, row.status_version, row.scaffold_generation, becomesIdea, planRevision, criteria, [...marks]]), keeps, [...blockers.keys()]]))
      .digest("hex")
      .slice(0, 16);
    return { scope, set, preview: { root: root!, subIdeas, records: set.records, blockers: [...blockers.values()], removes, keeps, fingerprint } };
  }

  private row(id: string): Row {
    return this.store.stmt("SELECT * FROM issues WHERE id = ?").get(id) as unknown as Row;
  }

  private childrenOf(id: string, beside: TakenBeside): Row[] {
    return (this.store.stmt(`SELECT * FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)} ORDER BY created_at, rowid`).all(id) as unknown as Row[]).filter((row) => !beside.records.has(row.id));
  }

  /**
   * Every task a scaffold of this record made that is still there, whatever generation made it and
   * wherever it was moved: by its origin, and by its id where an earlier build recorded no origin.
   */
  private tasksOf(id: string, beside: TakenBeside): Row[] {
    const lead = `${id}/`;
    const rows = this.store.stmt(`SELECT * FROM issues WHERE origin_kind = ? AND substr(origin_id, 1, ?) = ? AND ${visibleSql(this.db)} ORDER BY created_at, rowid`)
      .all(SCAFFOLD_ORIGIN_KIND, lead.length, lead) as unknown as Row[];
    const planRows = this.store.stmt("SELECT row_id FROM plan_rows WHERE idea_id = ?").all(id) as Array<{ row_id: string }>;
    const unnamed = this.store.stmt(`SELECT * FROM issues WHERE origin_kind = 'manual' AND id IN (SELECT value FROM json_each(?)) AND ${visibleSql(this.db)} ORDER BY created_at, rowid`)
      .all(JSON.stringify(planRows.map((planRow) => scaffoldTaskId(id, planRow.row_id, 0)))) as unknown as Row[];
    return [...rows, ...unnamed].filter((row) => !beside.records.has(row.id));
  }

  /** What is under the made tasks and no scaffold here made: somebody's own. What the same write would take for itself is no exception: voided with its task, it would never come back. */
  private addedUnder(made: ReadonlyMap<string, Row>): Row[] {
    const out: Row[] = [];
    const seen = new Set(made.keys());
    let level = [...made.keys()];
    for (let depth = 0; level.length > 0 && depth <= MAX_TREE_DEPTH; depth += 1) {
      const under = level.flatMap((id) => this.childrenOf(id, NOTHING_BESIDE)).filter((row) => !seen.has(row.id));
      for (const row of under) seen.add(row.id);
      out.push(...under);
      level = under.map((row) => row.id);
    }
    return out;
  }

  private scaffolded(row: Row): Scaffolded {
    return {
      row,
      becomesIdea: returnsToIdea(row),
      planRevision: this.scaffoldedPlan(row.id),
      criteria: this.criteriaOf(row),
      marks: heldMarks(this.db, row.id),
    };
  }

  /** The head of the plan document while its text is one a scaffold wrote, and nobody made it an instruction. */
  private scaffoldedPlan(id: string): number | null {
    const revisions = this.store.stmt("SELECT revision, body, change_summary, instructions, retracted FROM document_revisions WHERE issue_id = ? AND key = ? ORDER BY revision DESC")
      .all(id, PLAN_KEY) as Array<{ revision: number; body: string; change_summary: string | null; instructions: number; retracted: number }>;
    const head = revisions[0];
    if (head === undefined || head.retracted === 1 || head.instructions === 1) return null;
    return revisions.some((revision) => writtenSummary(revision.change_summary)?.startsWith(SCAFFOLDED_SUMMARY) && revision.body === head.body) ? head.revision : null;
  }

  /**
   * Whose the epic's acceptance criteria are. The scaffold's only when the plan document it wrote
   * says it wrote them too (`scaffoldedCriteriaSummary`): a ticket turned into an idea may have had
   * the very ones its plan repeats. Unchanged while they read as some revision of the plan's
   * acceptance section did, since the plan may have been corrected since.
   */
  private criteriaOf(row: Row): Scaffolded["criteria"] {
    const held = JSON.parse(row.acceptance_criteria ?? "[]") as string[];
    if (row.kind === IDEA_KIND || held.length === 0) return "none";
    const bodies = this.store.stmt("SELECT body, change_summary FROM document_revisions WHERE issue_id = ? AND key = ?");
    const read = (key: string) => bodies.all(row.id, key) as Array<{ body: string; change_summary: string | null }>;
    if (!read(SECTION_KEYS.acceptance).some(({ body }) => JSON.stringify(readSection("acceptance", body)) === JSON.stringify(held))) return "changed";
    const wrote = scaffoldedCriteriaSummary(row.scaffold_generation);
    return read(PLAN_KEY).some((revision) => writtenSummary(revision.change_summary) === wrote) ? "scaffolded" : "unrecorded";
  }

  /** Why one record's scaffold may not be undone, beside what the void guards ask of it. */
  private problems({ row, becomesIdea }: Scaffolded): string[] {
    const problems: string[] = [];
    const delivers = this.names(planLinksOf(this.db, row.id));
    if (delivers.length > 0) problems.push(`is delivered by ${delivers.join(", ")}, which it links (unlink it first)`);
    if (!becomesIdea) return problems;
    // An idea is no work another idea can adopt, sits under no ticket, and holds a number of its own.
    const adoptedBy = this.names((this.store.stmt("SELECT idea_id AS id FROM plan_links WHERE issue_id = ? ORDER BY linked_at, idea_id").all(row.id) as Array<{ id: string }>).map((link) => link.id));
    if (adoptedBy.length > 0) problems.push(`is linked to ${adoptedBy.join(", ")} (unlink it first)`);
    const parent = row.parent_id === null ? null : this.row(row.parent_id);
    if (parent !== null && parent.kind !== IDEA_KIND && parent.plan_maturity === null) problems.push(`is under ${parent.identifier}, which is not part of the plan (move it out first)`);
    // Only a start by hand puts a ticket on a flow (`ticket-flow.ts`), and nothing takes it off.
    if (row.flow_id !== null) problems.push("was worked through a flow, and an idea follows none");
    if (row.pickup_hold !== null) problems.push("is held from pickup (settle the hold first)");
    const number = row.plan_idea_number!;
    if (number.includes("+") || this.store.stmt("SELECT 1 AS hit FROM issues WHERE identifier = ?").get(number) !== undefined) problems.push(`has an idea number another device's idea holds too, ${number} (sync first)`);
    return problems;
  }

  private names(ids: readonly string[]): string[] {
    const issues = this.store.issuesById(ids);
    return ids.map((id) => (issues.has(id) ? displayRef(issues.get(id)!) : id));
  }

  /** What the scaffold touched on one record and this leaves, with why. */
  private kept({ row, becomesIdea, planRevision, criteria }: Scaffolded, beside: TakenBeside): string[] {
    const out: string[] = [];
    if (row.kind !== IDEA_KIND && !becomesIdea) out.push(`${name(row)} stays an epic: it was promoted on its own, or scaffolded before that was recorded`);
    const holds = this.store.stmt("SELECT 1 AS hit FROM documents d JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision WHERE d.issue_id = ? AND d.key = ? AND r.retracted = 0");
    if (planRevision === null && !beside.planDocuments.has(row.id) && holds.get(row.id, PLAN_KEY) !== undefined) out.push(`The plan document of ${name(row)} stays: it was written or changed by somebody else`);
    if (criteria === "changed") out.push(`The acceptance criteria of ${name(row)} stay: they are not the ones the scaffold wrote`);
    if (criteria === "unrecorded") out.push(`The acceptance criteria of ${name(row)} stay: nothing records that the scaffold wrote them`);
    return out;
  }
}

/** What to call a record now: its ticket number, or its idea number while it holds no other. */
export const nameOf = (record: Pick<UnscaffoldedRecord, "identifier" | "number">): string => record.identifier ?? record.number ?? "the idea";

const numberOf = (row: Row): string | null => row.plan_idea_number ?? (isIdeaNumber(row.identifier) ? row.identifier : null);
const name = (row: Row): string => nameOf({ identifier: isIdeaNumber(row.identifier) ? null : row.identifier, number: numberOf(row) });
const nameIn = (scope: readonly Scaffolded[], id: string | null): string => name(scope.find((entry) => entry.row.id === id)!.row);
