/**
 * The Plan view's boards and timeline as data: which ideas sit in which column of each lens,
 * how child ideas nest under their parent, what a drop writes, and where a bar sits on the
 * timeline. Pure, so `plan-model.test.ts` pins it without rendering.
 */
import type { HorizonData, IdeaData, Maturity, PlanData } from "../../lib/plan-types.js";

export type Lens = "ideas" | "horizons" | "timeline";

export const LENSES: ReadonlyArray<{ id: Lens; label: string }> = [
  { id: "ideas", label: "Ideas" },
  { id: "horizons", label: "Horizons" },
  { id: "timeline", label: "Timeline" },
];

/** What dropping an idea on a column changes. */
export type DropTarget = { maturity: Maturity } | { horizon: string | null };

export interface BoardColumn {
  /** Stable key: `m:raw`, `h:<horizon id>`, `h:` for Unscheduled. */
  key: string;
  title: string;
  hint: string;
  ideas: IdeaData[];
  drop: DropTarget;
  horizon?: HorizonData;
}

/** The Ideas lens's columns: thinking. Shaping is the hand-off to Horizons, so shaped has no column here. */
export const MATURITY_COLUMNS: ReadonlyArray<{ id: Exclude<Maturity, "dropped" | "shaped">; title: string; hint: string }> = [
  { id: "raw", title: "Raw", hint: "just captured" },
  { id: "exploring", title: "Exploring", hint: "questions open" },
];

/** Work started from an idea lives in the tracker; the Ideas lens shows what is still being shaped. */
export function isStarted(idea: IdeaData): boolean {
  return idea.stage === "started" || idea.stage === "shipped";
}

export interface IdeasIndex {
  readonly length: number;
  readonly byId: ReadonlyMap<string, IdeaData>;
  readonly childrenByParent: ReadonlyMap<string, IdeaData[]>;
  readonly liveChildrenByParent: ReadonlyMap<string, IdeaData[]>;
  readonly liveByCarriedBy: ReadonlyMap<string | null, IdeaData[]>;
}

const ideasIndexCache = new WeakMap<readonly IdeaData[], IdeasIndex>();
const horizonNamesCache = new WeakMap<ReadonlyArray<{ id: string; name: string }>, { length: number; map: ReadonlyMap<string, string> }>();
const horizonsByIdCache = new WeakMap<readonly HorizonData[], { length: number; map: ReadonlyMap<string, HorizonData> }>();

/** Single-pass WeakMap-cached indexes over `ideas` (O(N) once per array reference). */
export function getIdeasIndex(ideas: readonly IdeaData[]): IdeasIndex {
  const cached = ideasIndexCache.get(ideas);
  if (cached && cached.length === ideas.length) return cached;
  const byId = new Map<string, IdeaData>();
  const childrenByParent = new Map<string, IdeaData[]>();
  const liveChildrenByParent = new Map<string, IdeaData[]>();
  const liveByCarriedBy = new Map<string | null, IdeaData[]>();
  for (let i = 0; i < ideas.length; i++) {
    const idea = ideas[i]!;
    byId.set(idea.id, idea);
    if (idea.parentId !== null) {
      let children = childrenByParent.get(idea.parentId);
      if (!children) {
        children = [];
        childrenByParent.set(idea.parentId, children);
      }
      children.push(idea);
    }
    if (idea.state !== "dropped") {
      if (idea.parentId !== null) {
        let liveChildren = liveChildrenByParent.get(idea.parentId);
        if (!liveChildren) {
          liveChildren = [];
          liveChildrenByParent.set(idea.parentId, liveChildren);
        }
        liveChildren.push(idea);
      }
      let carried = liveByCarriedBy.get(idea.carriedBy);
      if (!carried) {
        carried = [];
        liveByCarriedBy.set(idea.carriedBy, carried);
      }
      carried.push(idea);
    }
  }
  const index: IdeasIndex = { length: ideas.length, byId, childrenByParent, liveChildrenByParent, liveByCarriedBy };
  ideasIndexCache.set(ideas, index);
  return index;
}

/** WeakMap-cached horizon id -> name map. */
export function getHorizonNames(horizons: ReadonlyArray<{ id: string; name: string }>): ReadonlyMap<string, string> {
  const cached = horizonNamesCache.get(horizons);
  if (cached && cached.length === horizons.length) return cached.map;
  const map = new Map<string, string>();
  for (let i = 0; i < horizons.length; i++) {
    const h = horizons[i]!;
    map.set(h.id, h.name);
  }
  horizonNamesCache.set(horizons, { length: horizons.length, map });
  return map;
}

function horizonsById(horizons: readonly HorizonData[]): ReadonlyMap<string, HorizonData> {
  const cached = horizonsByIdCache.get(horizons);
  if (cached && cached.length === horizons.length) return cached.map;
  const map = new Map<string, HorizonData>();
  for (let i = 0; i < horizons.length; i++) {
    const h = horizons[i]!;
    map.set(h.id, h);
  }
  horizonsByIdCache.set(horizons, { length: horizons.length, map });
  return map;
}

/** The idea's ancestors, nearest first. */
export function ancestorsOf(plan: PlanData, idea: IdeaData): IdeaData[] {
  const index = getIdeasIndex(plan.ideas).byId;
  const out: IdeaData[] = [];
  let seen: Set<IdeaData> | null = null;
  let cursor = idea.parentId === null ? undefined : index.get(idea.parentId);
  while (cursor) {
    if (seen ? seen.has(cursor) : out.includes(cursor)) break;
    out.push(cursor);
    if (seen) seen.add(cursor);
    else if (out.length === 8) seen = new Set(out);
    cursor = cursor.parentId === null ? undefined : index.get(cursor.parentId);
  }
  return out;
}

/** Every idea under this one, in plan order. */
export function descendantsOf(plan: PlanData, idea: IdeaData): IdeaData[] {
  const { childrenByParent } = getIdeasIndex(plan.ideas);
  const out: IdeaData[] = [];
  const seen = new Set<IdeaData>();
  const walk = (id: string) => {
    const children = childrenByParent.get(id);
    if (!children) return;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      walk(child.id);
    }
  };
  walk(idea.id);
  return out;
}

/** The states that are still thinking. Shaping is the hand-off: a shaped record is delivery's. */
const THINKING = new Set(["raw", "exploring"]);

/** The states delivery tracks: shaped and ready, underway, landed. */
const DELIVERY = new Set(["shaped", "started", "shipped"]);

/**
 * The Ideas lens is thinking only: a record in its own raw or exploring state. Shaped, it is
 * ready and moves to Horizons, whatever its parent is doing; under a started parent, a sub-idea
 * still being explored is still thinking. No record is a card in both lenses; one being explored
 * on a horizon also holds a reserved row there, which is not a card.
 */
export function inIdeasLens(_plan: PlanData, idea: IdeaData): boolean {
  return THINKING.has(idea.state);
}

/** The Horizons lens is delivery: shaped, started and shipped records, nothing still being thought. */
export function inHorizonsLens(idea: IdeaData): boolean {
  return DELIVERY.has(idea.state);
}

/** Its work has all landed: the one test every shipped mark reads. */
export function isShipped(idea: IdeaData): boolean {
  return idea.state === "shipped";
}

export function ideasColumns(plan: PlanData): BoardColumn[] {
  return MATURITY_COLUMNS.map((column) => ({
    key: `m:${column.id}`,
    title: column.title,
    hint: column.hint,
    ideas: plan.ideas.filter((idea) => idea.maturity === column.id && inIdeasLens(plan, idea)),
    drop: { maturity: column.id },
  }));
}

export function droppedIdeas(plan: PlanData): IdeaData[] {
  return plan.ideas.filter((idea) => idea.state === "dropped");
}

/**
 * The Horizons lens's columns: Unscheduled, then each horizon. A column's delivery records are
 * those its horizon carries (`carriedBy`): a sub-idea scheduled on none sits with the parent whose
 * horizon carries it, as the horizon's counts read it; what each column draws is its tree
 * (`plan-tree.ts`), which adds its reserved rows and dimmed sub-ideas.
 */
export function horizonsColumns(plan: PlanData): BoardColumn[] {
  const byCarrier = new Map<string | null, IdeaData[]>();
  for (let i = 0; i < plan.ideas.length; i++) {
    const idea = plan.ideas[i]!;
    if (!inHorizonsLens(idea)) continue;
    let bucket = byCarrier.get(idea.carriedBy);
    if (!bucket) {
      bucket = [];
      byCarrier.set(idea.carriedBy, bucket);
    }
    bucket.push(idea);
  }
  const unscheduled: BoardColumn = {
    key: "h:",
    title: "Unscheduled",
    hint: "Ready, no horizon yet",
    ideas: byCarrier.get(null) ?? [],
    drop: { horizon: null },
  };
  return [
    unscheduled,
    ...plan.horizons.map((horizon) => ({
      key: `h:${horizon.id}`,
      title: horizon.name,
      hint: horizon.date ? "" : "no date",
      ideas: byCarrier.get(horizon.id) ?? [],
      drop: { horizon: horizon.id },
      horizon,
    })),
  ];
}

/**
 * The columns work may be moved to from a move menu, a drop or the drop rail: Not scheduled and
 * every horizon that is neither archived (the server refuses moving work onto one) nor shipped
 * (moving work onto it would reopen what the person sees as done). The lens still draws them all.
 */
export function moveColumns(columns: readonly BoardColumn[]): BoardColumn[] {
  return columns.filter((column) => !column.horizon || (!column.horizon.archived && !horizonDone(column.horizon)));
}

/**
 * A horizon the server reads as shipped: its milestone is done. Never read from the cards, nor
 * from its progress: a member reopened or held for review, a record still being explored, or an
 * idea whose work sits on another horizon can leave every counted unit landed while it is open.
 * Its column folds to a ✓ summary.
 */
export function horizonDone(horizon: Pick<HorizonData, "shipped" | "awaitingApproval">): boolean {
  return !horizon.awaitingApproval && horizon.shipped;
}

/** The late and not-started split of a set of ideas: never one lumped number. */
export interface RiskCounts {
  late: number;
  notStarted: number;
  started: number;
}

export function riskOf(ideas: readonly IdeaData[]): RiskCounts {
  return {
    late: ideas.filter((idea) => idea.late).length,
    notStarted: ideas.filter((idea) => idea.notStarted).length,
    started: ideas.filter(isStarted).length,
  };
}

/** `2 late · 4 not started`, or null when neither applies. */
export function riskWords(risk: RiskCounts, withStarted = false): string | null {
  const parts = [
    risk.late > 0 ? `${risk.late} late` : null,
    risk.notStarted > 0 ? `${risk.notStarted} not started` : null,
    withStarted && risk.started > 0 ? `${risk.started} started` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * One card on a board. A child idea sits under its parent's card when both are in the same
 * column; one in another column is its own card there, labelled with its parent.
 */
export interface BoardEntry {
  idea: IdeaData;
  /** Descendants in this same column, nested under this card. */
  nested: IdeaData[];
  /** Every descendant, wherever it sits: what the card's count and rollup read. */
  descendants: IdeaData[];
  /** The parent's title when the parent is not in this column. */
  parentTitle: string | null;
}

export function columnEntries(plan: PlanData, column: BoardColumn): BoardEntry[] {
  const here = new Set<string>();
  for (let i = 0; i < column.ideas.length; i++) here.add(column.ideas[i]!.id);
  const { byId } = getIdeasIndex(plan.ideas);
  const hasAncestorHere = (idea: IdeaData): boolean => {
    let seen: Set<string> | null = null;
    let steps = 0;
    let cursor = idea.parentId === null ? undefined : byId.get(idea.parentId);
    while (cursor) {
      if (here.has(cursor.id)) return true;
      steps++;
      if (seen) {
        if (seen.has(cursor.id)) break;
        seen.add(cursor.id);
      } else if (steps > 8) {
        seen = new Set([idea.id, cursor.id]);
      } else if (cursor.id === idea.id) {
        break;
      }
      cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
    }
    return false;
  };
  const entries: BoardEntry[] = [];
  for (let i = 0; i < column.ideas.length; i++) {
    const idea = column.ideas[i]!;
    if (hasAncestorHere(idea)) continue;
    const descendants = descendantsOf(plan, idea);
    const nested: IdeaData[] = [];
    for (let j = 0; j < descendants.length; j++) {
      const child = descendants[j]!;
      if (here.has(child.id)) nested.push(child);
    }
    entries.push({
      idea,
      nested,
      descendants,
      parentTitle: idea.parentId === null ? null : (byId.get(idea.parentId)?.title ?? null),
    });
  }
  return entries;
}

/**
 * Is the drop a change at all? A drop on the column the idea already sits in writes nothing.
 * Columns place a record where it is carried (`carriedBy`), so a sub-idea that follows its parent
 * dropped back on that column stays following it rather than being pinned there.
 */
export function dropChanges(idea: IdeaData, target: DropTarget): boolean {
  return "maturity" in target ? idea.maturity !== target.maturity : idea.carriedBy !== target.horizon;
}

export function dropBody(target: DropTarget): Record<string, unknown> {
  return "maturity" in target ? { maturity: target.maturity } : { horizon: target.horizon };
}

const DAY_FMT_WITH_YEAR = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const DAY_FMT_SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dayLabelCache = new Map<string, string>();

/** `Dec 31, 2026`: a calendar day, read in UTC as the store writes it. */
export function dayLabel(day: string | null, withYear = true): string {
  if (!day) return "";
  const key = withYear ? `y:${day}` : `s:${day}`;
  const cached = dayLabelCache.get(key);
  if (cached !== undefined) return cached;
  const date = new Date(`${day}T00:00:00.000Z`);
  const formatted = (withYear ? DAY_FMT_WITH_YEAR : DAY_FMT_SHORT).format(date);
  if (dayLabelCache.size > 4096) dayLabelCache.clear();
  dayLabelCache.set(key, formatted);
  return formatted;
}

export function horizonOf(plan: PlanData, idea: IdeaData): HorizonData | null {
  return idea.horizonId === null ? null : (horizonsById(plan.horizons).get(idea.horizonId) ?? null);
}

export function parentOf(plan: PlanData, idea: IdeaData): IdeaData | null {
  return idea.parentId === null ? null : (getIdeasIndex(plan.ideas).byId.get(idea.parentId) ?? null);
}

// ---------------------------------------------------------------- the timeline

const MS_PER_DAY = 86_400_000;

export function dayIndex(day: string): number {
  return Math.round(Date.parse(`${day}T00:00:00.000Z`) / MS_PER_DAY);
}

export function dayOf(index: number): string {
  return new Date(index * MS_PER_DAY).toISOString().slice(0, 10);
}

export interface TimelineRow {
  idea: IdeaData;
  depth: number;
  /** Has children that this row can fold. */
  folds: boolean;
}

export interface TimelineGroup {
  key: string;
  title: string;
  date: string | null;
  horizon: HorizonData | null;
  rows: TimelineRow[];
  /** Ideas in the group with no planned window. */
  undated: IdeaData[];
}

/** A planned window, or an actual one: work that started, or landed on a day with no start (delivered outside the tracker). */
function hasWindow(idea: IdeaData): boolean {
  return idea.planned.start !== null || idea.planned.target !== null || idea.actual.start !== null || idea.actual.end !== null;
}

/**
 * Rows grouped by the horizon that carries them (`carriedBy`, as the Horizons lens places them),
 * in order, then the ideas no horizon carries. Inside a group, child ideas follow their parent
 * indented (a child on another horizon sits in that horizon's group at depth 0). Folded parents
 * hide their rows. Dropped ideas are left out.
 */
export function timelineGroups(plan: PlanData, folded: ReadonlySet<string> = new Set()): TimelineGroup[] {
  const byCarrier = new Map<string | null, IdeaData[]>();
  for (let i = 0; i < plan.ideas.length; i++) {
    const idea = plan.ideas[i]!;
    if (idea.maturity === "dropped") continue;
    let bucket = byCarrier.get(idea.carriedBy);
    if (!bucket) {
      bucket = [];
      byCarrier.set(idea.carriedBy, bucket);
    }
    bucket.push(idea);
  }
  const groups: Array<{ key: string; title: string; date: string | null; horizon: HorizonData | null; ideas: IdeaData[] }> = [
    ...plan.horizons.map((horizon) => ({
      key: horizon.id,
      title: horizon.name,
      date: horizon.date,
      horizon,
      ideas: byCarrier.get(horizon.id) ?? [],
    })),
    { key: "", title: "No horizon", date: null, horizon: null, ideas: byCarrier.get(null) ?? [] },
  ];
  const result: TimelineGroup[] = [];
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g]!;
    const here = new Set<string>();
    const childrenByParent = new Map<string, IdeaData[]>();
    for (let i = 0; i < group.ideas.length; i++) {
      const idea = group.ideas[i]!;
      here.add(idea.id);
      if (idea.parentId !== null) {
        let children = childrenByParent.get(idea.parentId);
        if (!children) {
          children = [];
          childrenByParent.set(idea.parentId, children);
        }
        children.push(idea);
      }
    }
    const rows: TimelineRow[] = [];
    const undated: IdeaData[] = [];
    const place = (idea: IdeaData, depth: number) => {
      const children = childrenByParent.get(idea.id) ?? [];
      if (hasWindow(idea) || children.some(hasWindow)) rows.push({ idea, depth, folds: children.length > 0 });
      else undated.push(idea);
      if (folded.has(idea.id)) return;
      for (let i = 0; i < children.length; i++) place(children[i]!, depth + 1);
    };
    for (let i = 0; i < group.ideas.length; i++) {
      const candidate = group.ideas[i]!;
      if (candidate.parentId === null || !here.has(candidate.parentId)) place(candidate, 0);
    }
    if (rows.length > 0 || undated.length > 0 || (group.horizon !== null && (group.horizon.memberCount > 0 || group.horizon.awaitingApproval || group.horizon.shipped))) {
      result.push({ key: group.key, title: group.title, date: group.date, horizon: group.horizon, rows, undated });
    }
  }
  return result;
}

/** The days the timeline spans: every planned, baseline and actual day, today and every dated horizon, padded. */
export function timelineRange(plan: PlanData, extra: readonly string[] = []): { from: number; to: number } {
  // `extra`: other days the axis must reach (Features' plain epics' real starts and ends).
  const days: number[] = [dayIndex(plan.today), ...extra.map((day) => dayIndex(day.slice(0, 10)))];
  for (const horizon of plan.horizons) if (horizon.date) days.push(dayIndex(horizon.date));
  for (const idea of plan.ideas) {
    if (idea.maturity === "dropped") continue;
    for (const day of [idea.planned.start, idea.planned.target, idea.baseline?.start, idea.baseline?.target, idea.actual.start, idea.actual.end, idea.actual.forecastEnd]) {
      if (day) days.push(dayIndex(day));
    }
  }
  const from = Math.min(...days);
  const to = Math.max(...days);
  // Pad to whole months on both sides so the axis starts and ends on a month line.
  const start = new Date(from * MS_PER_DAY);
  const end = new Date(to * MS_PER_DAY);
  return {
    from: Math.floor(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1) / MS_PER_DAY),
    to: Math.floor(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 2, 1) / MS_PER_DAY),
  };
}

export function monthsIn(range: { from: number; to: number }): Array<{ day: number; label: string }> {
  const out: Array<{ day: number; label: string }> = [];
  const cursor = new Date(range.from * MS_PER_DAY);
  while (cursor.getTime() / MS_PER_DAY < range.to) {
    out.push({
      day: Math.round(cursor.getTime() / MS_PER_DAY),
      label: cursor.toLocaleDateString("en-US", { month: "short", ...(cursor.getUTCMonth() === 0 ? { year: "numeric" } : {}), timeZone: "UTC" }),
    });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out;
}

/** A planned window being dragged: the whole bar moves, or one edge does. Never inverts. */
export function dragWindow(
  window: { start: number; end: number },
  mode: "move" | "start" | "end",
  deltaDays: number,
): { start: number; end: number } {
  if (mode === "move") return { start: window.start + deltaDays, end: window.end + deltaDays };
  if (mode === "start") return { start: Math.min(window.start + deltaDays, window.end), end: window.end };
  return { start: window.start, end: Math.max(window.end + deltaDays, window.start) };
}

/** A dependency drawn on the timeline: from the record waited on to the one waiting. */
export interface DependencyEdge {
  from: string;
  to: string;
}

/** Every dependency between two rows the timeline shows, each once. */
export function dependencyEdges(plan: PlanData, shown: ReadonlySet<string>): DependencyEdge[] {
  const { byId } = getIdeasIndex(plan.ideas);
  // A record and its ancestor never wait on each other: the parent's work holds the child's.
  const isAncestor = (ancestor: string, of: string): boolean => {
    let seen: Set<string> | null = null;
    let steps = 0;
    for (let at = byId.get(of)?.parentId ?? null; at !== null; at = byId.get(at)?.parentId ?? null) {
      if (at === ancestor) return true;
      steps++;
      if (seen) {
        if (seen.has(at)) break;
        seen.add(at);
      } else if (steps > 8) {
        seen = new Set([of, at]);
      } else if (at === of) {
        break;
      }
    }
    return false;
  };
  const edges: DependencyEdge[] = [];
  for (let i = 0; i < plan.ideas.length; i++) {
    const idea = plan.ideas[i]!;
    if (!shown.has(idea.id) || idea.dependsOn.length === 0) continue;
    for (let j = 0; j < idea.dependsOn.length; j++) {
      const from = idea.dependsOn[j]!;
      if (shown.has(from) && from !== idea.id && !isAncestor(from, idea.id) && !isAncestor(idea.id, from)) edges.push({ from, to: idea.id });
    }
  }
  return edges;
}

/** What each lens draws, so a narrowed plan with nothing for it says so instead of showing empty columns. */
const LENS_HOLDS: Record<Lens, (idea: IdeaData, plan: PlanData) => boolean> = {
  ideas: (idea, plan) => inIdeasLens(plan, idea) || idea.state === "dropped",
  horizons: (idea) => idea.state !== "dropped" && (inHorizonsLens(idea) || idea.carriedBy !== null),
  timeline: (idea) => idea.maturity !== "dropped",
};

/** Does the narrowed plan hold anything this lens draws? On the Roadmap a plain epic counts too. */
export function lensHolds(lens: Lens, plan: PlanData): boolean {
  return plan.ideas.some((idea) => LENS_HOLDS[lens](idea, plan)) || (lens === "horizons" && (plan.features ?? []).some((feature) => feature.state !== "dropped"));
}
