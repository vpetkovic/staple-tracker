/**
 * A FEATURE'S WORK, as data (DESIGN-SPEC §6.3, "Work"): what was done, what is being done and
 * what is planned, in order, grouped by sub-feature.
 *
 *   Live work — the feature's tickets, read from the rows the page already holds (`/api/issues`,
 *     on the session), each the task row of Tasks.
 *   Planned work — the breakdown rows of its plans that are not tickets yet, read from the same
 *     scoped graph the Map draws (`/api/graph?root=`): each with its estimate and what it comes
 *     after.
 *   Sub-features — the feature's child ideas and epics, in plan order. One that is not started
 *     yet is a section too, with its state, its planned rows and its Scaffold.
 *
 * Nothing is invented: a sub-feature, a row or an estimate the payloads do not carry is left out.
 */
import type { FeatureState, IdeaData } from "@/lib/plan-types";
import type { IssueDetail, IssueRow, ScopedGraph, StatusCategory } from "@/lib/types";
import { offers } from "../plain-actions";
import { planRecordOf } from "../plan-record";

export interface PlannedRow {
  /** The planned node's id, `APP-3/U4`. */
  id: string;
  key: string;
  title: string;
  estimate: string | null;
  /** What it comes after, as the breakdown says it: a row's key in the same plan, else an identifier. */
  after: string[];
}

export interface WorkSection {
  /** "own" for the feature's own work, else the sub-feature's issue id. */
  id: string;
  /** The sub-feature, or null for the feature's own work. */
  sub: {
    issueId: string;
    /** What opens it: its ticket number, its idea number, or an unnumbered idea's id. */
    ref: string;
    title: string;
    /** Its numbers as the row shows them (`I-APP-11 · APP-41`). */
    numbers: string[];
    state: FeatureState;
    noPlan: boolean;
    /** Its plan record's facts, when it has one. */
    idea: IdeaData | null;
  } | null;
  /** Open live work first (review, active, blocked, ready, then backlog), as task rows. */
  open: IssueRow[];
  /** Finished work, folded under "N done". */
  done: IssueRow[];
  planned: PlannedRow[];
  /** Done and total of its live tickets (cancelled left out). */
  count: { done: number; total: number };
  /** `36% · 4 of 11`, `Shaped · 6 planned tasks · 9d`, `Exploring · 5 of 10 written`. */
  standing: string;
  /** Its Scaffold, while its state offers one; `held` says why it cannot run yet. */
  scaffold: { ideaId: string; ref: string; held: string | null } | null;
}

const OPEN_ORDER: StatusCategory[] = ["review", "gated", "active", "blocked", "ready", "unstarted"];
const FEATURE_KINDS = new Set(["epic", "idea"]);

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** A plan's working day, as the store reads estimates: `1d` is eight hours. */
const HOURS_PER_DAY = 8;
const PLAIN = /^(\d+(?:\.\d+)?)\s*(h|hrs?|hours?|d|days?)$/i;

/** The planned rows' total, `9d` or `6h`, only when every row has a plain estimate; else null. */
export function plannedTotal(rows: readonly { estimate: string | null }[]): string | null {
  if (rows.length === 0) return null;
  let hours = 0;
  for (const row of rows) {
    const match = PLAIN.exec((row.estimate ?? "").trim());
    if (!match) return null;
    hours += Number(match[1]) * (match[2]!.toLowerCase().startsWith("d") ? HOURS_PER_DAY : 1);
  }
  return hours >= HOURS_PER_DAY ? `${Number((hours / HOURS_PER_DAY).toFixed(1))}d` : `${Number(hours.toFixed(1))}h`;
}

/** Every descendant of `rootId` in `rows`, depth first in the rows' order. */
export function descendantsOf(rootId: string, workspace: string, rows: readonly IssueRow[]): IssueRow[] {
  const children = new Map<string, IssueRow[]>();
  for (const row of rows) {
    if (row.workspace !== workspace || row.issue.parentId === null) continue;
    const list = children.get(row.issue.parentId) ?? [];
    list.push(row);
    children.set(row.issue.parentId, list);
  }
  const out: IssueRow[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    for (const child of children.get(id) ?? []) {
      if (seen.has(child.issue.id)) continue;
      seen.add(child.issue.id);
      out.push(child);
      walk(child.issue.id);
    }
  };
  walk(rootId);
  return out;
}

/**
 * The feature's live work: its descendants among the page's rows, or, when the rows do not hold
 * the feature (another workspace's record, rows not loaded yet), its direct children from the
 * detail.
 */
export function liveWorkOf(detail: IssueDetail, rows: readonly IssueRow[] | undefined): IssueRow[] {
  const workspace = detail.workspace;
  const held = rows?.some((row) => row.workspace === workspace && row.issue.id === detail.issue.id) ?? false;
  if (rows && held) return descendantsOf(detail.issue.id, workspace, rows);
  return detail.children.map((child) => ({ workspace, issue: child, claim: null }));
}

function byCategory(rows: readonly IssueRow[], categoryOf: (status: string) => StatusCategory): { open: IssueRow[]; done: IssueRow[]; count: { done: number; total: number } } {
  const open: IssueRow[] = [];
  const done: IssueRow[] = [];
  for (const row of rows) {
    const category = categoryOf(row.issue.status);
    if (category === "cancelled") continue;
    if (category === "done") done.push(row);
    else open.push(row);
  }
  open.sort((a, b) => OPEN_ORDER.indexOf(categoryOf(a.issue.status)) - OPEN_ORDER.indexOf(categoryOf(b.issue.status)));
  return { open, done, count: { done: done.length, total: open.length + done.length } };
}

/** Categories that mean work has begun, short of done (core/plan-store.ts `UNDERWAY_CATEGORIES`). */
const UNDERWAY: ReadonlySet<StatusCategory> = new Set(["active", "review", "gated"]);

/**
 * A plain sub-epic's state as the plan derives it (core/plan-store.ts `plainEpicStateOf`): done
 * ships, cancelled drops; open, it is started once anything under it is done, underway or ever
 * started, or it is itself underway, else not started. `under` is what the page's rows hold beneath
 * it; null when the rows do not reach that far, and then only its own status says (open is started).
 */
function plainState(category: StatusCategory, under: readonly IssueRow[] | null, categoryOf: (status: string) => StatusCategory): FeatureState {
  if (category === "done") return "shipped";
  if (category === "cancelled") return "dropped";
  if (under === null || UNDERWAY.has(category)) return "started";
  return under.some((row) => {
    const at = categoryOf(row.issue.status);
    return at !== "cancelled" && (row.issue.startedAt !== null || at === "done" || UNDERWAY.has(at));
  })
    ? "started"
    : "not_started";
}

function standingOf(state: FeatureState, idea: IdeaData | null, count: { done: number; total: number }, planned: readonly PlannedRow[]): string {
  if (state === "shaped" || (planned.length > 0 && count.total === 0 && state !== "started")) {
    const total = plannedTotal(planned);
    return ["Shaped", plural(planned.length, "planned task"), ...(total ? [total] : [])].join(" · ");
  }
  if (state === "exploring") return idea ? `Exploring · ${idea.completeness.filled} of ${idea.completeness.total} written` : "Exploring";
  if (state === "raw") return "Raw";
  if (state === "shipped") return count.total > 0 ? `Shipped · ${plural(count.total, "task")}` : "Shipped";
  if (state === "not_started") return count.total > 0 ? `Not started · ${plural(count.total, "task")}` : "Not started · no tasks yet";
  const units = idea && idea.units.total > 0 ? idea.units : null;
  const done = units?.done ?? count.done;
  const total = units?.total ?? count.total;
  if (total === 0) return "Started · no tasks yet";
  const percent = idea?.percent ?? Math.floor((done * 100) / total);
  return `${percent}% · ${done} of ${total}`;
}

/**
 * The planned rows of the scope, each given to the section it is under: the nearest record above
 * it that is a section, else the feature's own.
 */
function plannedBySection(graph: ScopedGraph | null, sectionOfGraphId: Map<string, string>): Map<string, PlannedRow[]> {
  const out = new Map<string, PlannedRow[]>();
  if (!graph) return out;
  const parentOf = new Map(graph.nodes.map((node) => [node.id, node.parent ?? null]));
  const after = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!edge.planned) continue;
    const list = after.get(edge.to) ?? [];
    list.push(edge.from);
    after.set(edge.to, list);
  }
  for (const node of graph.nodes) {
    if (!node.planned) continue;
    let section = "own";
    let at = node.parent ?? null;
    const seen = new Set<string>();
    while (at !== null && !seen.has(at)) {
      seen.add(at);
      const hit = sectionOfGraphId.get(at);
      if (hit) {
        section = hit;
        break;
      }
      at = parentOf.get(at) ?? null;
    }
    const record = node.id.slice(0, node.id.lastIndexOf("/"));
    const key = node.id.slice(node.id.lastIndexOf("/") + 1);
    const list = out.get(section) ?? [];
    list.push({
      id: node.id,
      key,
      title: node.title,
      estimate: node.estimate ?? null,
      after: (after.get(node.id) ?? []).map((from) => (from.startsWith(`${record}/`) ? from.slice(record.length + 1) : from)),
    });
    out.set(section, list);
  }
  return out;
}

/**
 * The feature's Work: its own work first when it has some, then each sub-feature in plan order
 * (its plan's sub-ideas, then its plain sub-epics in the tracker's order). A dropped sub-feature
 * is off the boards and not listed.
 */
export function featureWorkSections(
  detail: IssueDetail,
  rows: readonly IssueRow[] | undefined,
  graph: ScopedGraph | null,
  categoryOf: (status: string) => StatusCategory,
): WorkSection[] {
  const record = planRecordOf(detail);
  const live = liveWorkOf(detail, rows);
  const liveById = new Map(live.map((row) => [row.issue.id, row]));

  // The sub-features, in plan order: the plan's sub-ideas (promoted or not), then plain sub-epics.
  type Sub = NonNullable<WorkSection["sub"]>;
  const subs: Sub[] = [];
  const subIds = new Set<string>();
  for (const child of record?.children ?? []) {
    if (child.state === "dropped") continue;
    subIds.add(child.id);
    const numbers = [child.number, child.identifier].filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index);
    subs.push({ issueId: child.id, ref: child.identifier ?? child.number ?? child.id, title: child.title, numbers, state: child.state, noPlan: false, idea: child });
  }
  const directChildren = live.filter((row) => row.issue.parentId === detail.issue.id);
  // The rows reach beneath a sub-epic only when they hold the feature (`liveWorkOf`).
  const deep = rows?.some((row) => row.workspace === detail.workspace && row.issue.id === detail.issue.id) ?? false;
  for (const row of directChildren) {
    if (!FEATURE_KINDS.has(row.issue.kind) || subIds.has(row.issue.id)) continue;
    const state = plainState(categoryOf(row.issue.status), deep ? descendantsOf(row.issue.id, detail.workspace, live) : null, categoryOf);
    if (state === "dropped") continue;
    subIds.add(row.issue.id);
    const numbers = [row.issue.ideaNumber, row.issue.identifier].filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index);
    subs.push({ issueId: row.issue.id, ref: row.issue.identifier, title: row.issue.title, numbers, state, noPlan: true, idea: null });
  }

  // Each live row goes to the sub-feature it is under, else to the feature's own work.
  const sectionOfRow = new Map<string, string>();
  const ownerOf = (row: IssueRow): string => {
    const known = sectionOfRow.get(row.issue.id);
    if (known) return known;
    let at: IssueRow | undefined = row;
    const seen = new Set<string>();
    while (at && !seen.has(at.issue.id)) {
      seen.add(at.issue.id);
      if (at.issue.parentId && subIds.has(at.issue.parentId)) return at.issue.parentId;
      at = at.issue.parentId ? liveById.get(at.issue.parentId) : undefined;
    }
    return "own";
  };
  const liveOf = new Map<string, IssueRow[]>();
  for (const row of live) {
    if (subIds.has(row.issue.id)) continue;
    const owner = ownerOf(row);
    sectionOfRow.set(row.issue.id, owner);
    const list = liveOf.get(owner) ?? [];
    list.push(row);
    liveOf.set(owner, list);
  }

  // The graph names a record by its identifier: a ticket number, or an idea's number.
  const sectionOfGraphId = new Map<string, string>();
  for (const sub of subs) {
    for (const name of [...sub.numbers, sub.ref]) sectionOfGraphId.set(name, sub.issueId);
    const row = liveById.get(sub.issueId);
    if (row) sectionOfGraphId.set(row.issue.identifier, sub.issueId);
  }
  const planned = plannedBySection(graph, sectionOfGraphId);

  const sections: WorkSection[] = [];
  const own = byCategory(liveOf.get("own") ?? [], categoryOf);
  const ownPlanned = planned.get("own") ?? [];
  if (own.count.total > 0 || ownPlanned.length > 0) {
    const idea = record?.idea ?? null;
    sections.push({
      id: "own",
      sub: null,
      ...own,
      planned: ownPlanned,
      standing: [...(own.count.total > 0 || ownPlanned.length === 0 ? [plural(own.count.total, "task")] : []), ...(ownPlanned.length > 0 ? [`${ownPlanned.length} planned`] : [])].join(" · "),
      scaffold: idea && ownPlanned.length > 0 && offers(idea, "scaffold") ? scaffoldOf(idea, detail.issue.identifier) : null,
    });
  }
  for (const sub of subs) {
    const work = byCategory(liveOf.get(sub.issueId) ?? [], categoryOf);
    const rowsPlanned = planned.get(sub.issueId) ?? [];
    sections.push({
      id: sub.issueId,
      sub,
      ...work,
      planned: rowsPlanned,
      standing: standingOf(sub.state, sub.idea, work.count, rowsPlanned),
      // Scaffold makes tickets of planned rows: offered while there are some to make.
      scaffold: sub.idea && rowsPlanned.length > 0 && offers(sub.idea, "scaffold") ? scaffoldOf(sub.idea, sub.ref) : null,
    });
  }
  return sections;
}

function scaffoldOf(idea: IdeaData, ref: string): WorkSection["scaffold"] {
  const action = idea.actions.find((candidate) => candidate.id === "scaffold");
  return { ideaId: idea.id, ref, held: action?.disabledReason ?? null };
}

/** `4 of 11 done · 6 planned`: the toolbar's summary over every section. */
export function workSummary(sections: readonly WorkSection[]): string {
  const done = sections.reduce((sum, section) => sum + section.count.done, 0);
  const total = sections.reduce((sum, section) => sum + section.count.total, 0);
  const planned = sections.reduce((sum, section) => sum + section.planned.length, 0);
  return [...(total > 0 || planned === 0 ? [`${done} of ${total} done`] : []), ...(planned > 0 ? [`${planned} planned`] : [])].join(" · ");
}
