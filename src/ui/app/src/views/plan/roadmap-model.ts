/**
 * FEATURES › ROADMAP, the model the unified workflow adds to the Horizons lens: the plain epics (an
 * epic created directly, with no plan) as features on the horizon they sit on, shipped features
 * kept on a shelf until asked for, and the counts a section and a workspace print with the plain
 * epics in them. Pure, and it computes no percent: every one is the server's.
 */
import type { ActiveWorkData, FeatureState, HorizonData, IdeaData, PlainEpicFeatureData, PlanData } from "../../lib/plan-types.js";
import { getIdeasIndex, inHorizonsLens } from "./plan-model";
import { planTree, type TreeRow } from "./plan-tree";

/** A plain epic as a Roadmap row, with the plain epics under it on the same section. */
export interface FeatureRow {
  feature: PlainEpicFeatureData;
  children: FeatureRow[];
}

interface FeaturesIndex {
  readonly length: number;
  readonly byHorizon: ReadonlyMap<string | null, PlainEpicFeatureData[]>;
}

const featuresIndexCache = new WeakMap<readonly PlainEpicFeatureData[], FeaturesIndex>();

function getFeaturesIndex(features: readonly PlainEpicFeatureData[]): FeaturesIndex {
  const cached = featuresIndexCache.get(features);
  if (cached && cached.length === features.length) return cached;
  const byHorizon = new Map<string | null, PlainEpicFeatureData[]>();
  for (let i = 0; i < features.length; i++) {
    const feature = features[i]!;
    if (feature.state === "dropped") continue;
    let bucket = byHorizon.get(feature.horizonId);
    if (!bucket) {
      bucket = [];
      byHorizon.set(feature.horizonId, bucket);
    }
    bucket.push(feature);
  }
  const index: FeaturesIndex = { length: features.length, byHorizon };
  featuresIndexCache.set(features, index);
  return index;
}

/**
 * A section's plain epics as a tree: each under the nearest plain epic above it when that one is on
 * the same section, else a top row. In the payload's order (oldest first).
 */
export function plainEpicTree(features: readonly PlainEpicFeatureData[], horizonId: string | null): FeatureRow[] {
  const here = getFeaturesIndex(features).byHorizon.get(horizonId);
  if (!here || here.length === 0) return [];
  const ids = new Set<string>();
  const childrenByParent = new Map<string, PlainEpicFeatureData[]>();
  for (let i = 0; i < here.length; i++) {
    const feature = here[i]!;
    ids.add(feature.id);
    if (feature.parentId !== null) {
      let children = childrenByParent.get(feature.parentId);
      if (!children) {
        children = [];
        childrenByParent.set(feature.parentId, children);
      }
      children.push(feature);
    }
  }
  const seen = new Set<string>();
  const row = (feature: PlainEpicFeatureData): FeatureRow => {
    let children: FeatureRow[];
    if (seen.has(feature.id)) {
      children = [];
    } else {
      const rawChildren = childrenByParent.get(feature.id);
      if (!rawChildren || rawChildren.length === 0) {
        children = [];
      } else {
        seen.add(feature.id);
        children = rawChildren.map((child) => row(child));
        seen.delete(feature.id);
      }
    }
    return { feature, children };
  };
  const out: FeatureRow[] = [];
  for (let i = 0; i < here.length; i++) {
    const feature = here[i]!;
    if (feature.parentId === null || !ids.has(feature.parentId)) out.push(row(feature));
  }
  return out;
}

/** A section's top rows split in two: what it lists, and the shipped ones its shelf holds until shown. */
export function shelveShipped<T>(rows: readonly T[], stateOf: (row: T) => FeatureState): { shown: T[]; shipped: T[] } {
  const shown: T[] = [];
  const shipped: T[] = [];
  for (const row of rows) (stateOf(row) === "shipped" ? shipped : shown).push(row);
  return { shown, shipped };
}

export const ideaRowState = (row: TreeRow): FeatureState => row.idea.state;
export const featureRowState = (row: FeatureRow): FeatureState => row.feature.state;

/** Everything a section of the Roadmap lists: its ideas' tree and its plain epics, before the shelf. */
export function sectionRows(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string | null): { ideas: TreeRow[]; features: FeatureRow[] } {
  return {
    ideas: planTree({ horizonId, ideas: plan.ideas, horizons: plan.horizons }),
    features: plainEpicTree(plan.features ?? [], horizonId),
  };
}

/** A horizon's records as the Roadmap counts them: the server's, and the plain epics on it not started yet. */
export type RoadmapRecords = HorizonData["records"] & { notStarted?: number };

/** Every row of a plain-epic tree, top rows and the rows under them. */
function flatten(rows: readonly FeatureRow[]): FeatureRow[] {
  return rows.flatMap((row) => [row, ...flatten(row.children)]);
}

/**
 * A horizon as its header counts it on the Roadmap: the server's horizon with the plain epics on it
 * added to its records, by state, and to what has shipped. A plain epic with plain epics under it on
 * the horizon is a parent, as a parent idea is. One nothing under has begun is counted not started,
 * never started (`records.notStarted`, a count only the Roadmap adds). Members, units and the percent
 * are the server's already (a plain epic on a horizon is its member), so they are left as they are.
 */
export function withPlainEpics(horizon: HorizonData, features: readonly PlainEpicFeatureData[]): HorizonData & { records: RoadmapRecords } {
  const rows = flatten(plainEpicTree(features, horizon.id));
  if (rows.length === 0) return horizon;
  const records: RoadmapRecords = { ...horizon.records };
  let shipped = 0;
  for (const { feature, children } of rows) {
    if (children.length > 0) records.parentCount += 1;
    else {
      records.leaves += 1;
      if (feature.state === "shipped" || feature.state === "started") records[feature.state] += 1;
      else if (feature.state === "not_started") records.notStarted = (records.notStarted ?? 0) + 1;
    }
    if (feature.state === "shipped") shipped += 1;
  }
  return { ...horizon, records, shippedCount: horizon.shippedCount + shipped };
}

/** How many features Not scheduled holds: its ideas' top rows and its plain epics, every one. */
export function notScheduledCount(plan: Pick<PlanData, "ideas" | "horizons" | "features">): number {
  const { ideas, features } = sectionRows(plan, null);
  return ideas.length + flatten(features).length;
}

/** The states a workspace's summary counts, in the order a feature lives backwards: what is moving first. */
const SUMMARY_STATES = ["started", "not_started", "shaped", "exploring", "raw"] as const;

/** A state as a count says it: "2 not started". */
export const COUNT_WORDS: Partial<Record<FeatureState, string>> = { not_started: "not started" };

/** What a workspace holds, for its header on All workspaces: "2 started · 1 not started · 3 shaped · 2 exploring"; null with none. */
export function workspaceSummary(plan: Pick<PlanData, "ideas" | "features">): string | null {
  const counts: Record<string, number> = {};
  const add = (state: FeatureState) => (counts[state] = (counts[state] ?? 0) + 1);
  for (const idea of plan.ideas) if (idea.state !== "dropped") add(idea.state);
  for (const feature of plan.features ?? []) if (feature.state !== "dropped") add(feature.state);
  const parts = SUMMARY_STATES.filter((state) => (counts[state] ?? 0) > 0).map((state) => `${counts[state]} ${COUNT_WORDS[state] ?? state}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** A workspace has a feature to show: an idea or a plain epic that is not dropped. */
export function hasFeatures(plan: Pick<PlanData, "ideas" | "features">): boolean {
  return plan.ideas.some((idea: IdeaData) => idea.state !== "dropped") || (plan.features ?? []).some((feature) => feature.state !== "dropped");
}

/** A horizon section holds something to list on All workspaces: an idea it carries or a plain epic on it. */
export function sectionHolds(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string | null): boolean {
  const carried = getIdeasIndex(plan.ideas).liveByCarriedBy.get(horizonId);
  if (carried && carried.length > 0) {
    if (horizonId !== null) return true;
    for (let i = 0; i < carried.length; i++) if (inHorizonsLens(carried[i]!)) return true;
  }
  const features = plan.features;
  if (features && features.length > 0) {
    const onHorizon = getFeaturesIndex(features).byHorizon.get(horizonId);
    if (onHorizon && onHorizon.length > 0) return true;
  }
  return false;
}

/** "Dec 1 → Jan 9", "from Dec 1": a plain epic's window as its work ran; empty before any started, and while it is not started. */
export function featureWindow(feature: Pick<PlainEpicFeatureData, "actual" | "state">, day: (iso: string) => string): string {
  if (feature.state === "not_started") return "";
  const { start, end } = feature.actual;
  if (start && end && feature.state === "shipped") return `${day(start)} → ${day(end)}`;
  if (start) return `from ${day(start)}`;
  return "";
}

// ---------- the Roadmap's sections, phases and History (pure selectors the page draws from) ----------

/** One feature as the Roadmap lists it: an idea (a plan record) or a plain epic (no plan). */
export type RoadmapItem = { kind: "idea"; idea: IdeaData } | { kind: "epic"; feature: PlainEpicFeatureData };

/**
 * A feature row the Roadmap draws, an idea's and a plain epic's alike: what it is, where it stands
 * now (the server's `FeatureActivity`), the rows under it on the same section, and the parent it is
 * part of when that parent is not drawn above it (`Part of <parent>`). `tree` and `featureRow` are
 * the rows the existing outline renderers take (`PlanTree`, `FeatureRows`), for the one it is.
 */
export interface UnifiedRow {
  /** `idea:<id>` or `epic:<id>`: unique across both kinds. */
  key: string;
  item: RoadmapItem;
  id: string;
  /** Its ticket number, else its idea number; null for an idea an earlier build left unnumbered. */
  ref: string | null;
  title: string;
  state: FeatureState;
  underway: boolean;
  activeWork: ActiveWorkData | null;
  moving: boolean;
  lastActivityAt: string;
  createdAt: string;
  /** When it shipped: its actual end; null while it has not. */
  shippedAt: string | null;
  /** The parent it is part of, when that one is not the row above it here. */
  parentTitle: string | null;
  /** Still being thought (raw or exploring): a reserved row, never a delivery card. */
  reserved: boolean;
  /** Not carried by this section (`on <horizon>`, `unscheduled`): drawn dimmed; null when it is. */
  where: string | null;
  children: UnifiedRow[];
  tree: TreeRow | null;
  featureRow: FeatureRow | null;
}

const THINKING_STATES: ReadonlySet<FeatureState> = new Set(["raw", "exploring"]);

function ideaRow(row: TreeRow, parentTitle: string | null = row.parentTitle): UnifiedRow {
  const { idea } = row;
  return {
    key: `idea:${idea.id}`,
    item: { kind: "idea", idea },
    id: idea.id,
    ref: idea.identifier ?? idea.number,
    title: idea.title,
    state: idea.state,
    underway: idea.underway,
    activeWork: idea.activeWork,
    moving: idea.moving,
    lastActivityAt: idea.lastActivityAt,
    createdAt: idea.createdAt,
    shippedAt: idea.state === "shipped" ? idea.actual.end : null,
    parentTitle,
    reserved: row.reserved,
    where: row.where,
    children: row.children.map((child) => ideaRow(child, null)),
    tree: row,
    featureRow: null,
  };
}

function epicRow(row: FeatureRow, parentTitle: string | null = null): UnifiedRow {
  const { feature } = row;
  return {
    key: `epic:${feature.id}`,
    item: { kind: "epic", feature },
    id: feature.id,
    ref: feature.identifier,
    title: feature.title,
    state: feature.state,
    underway: feature.underway,
    activeWork: feature.activeWork,
    moving: feature.moving,
    lastActivityAt: feature.lastActivityAt,
    createdAt: feature.createdAt,
    shippedAt: feature.state === "shipped" ? feature.actual.end : null,
    parentTitle,
    reserved: false,
    where: null,
    children: row.children.map((child) => epicRow(child)),
    tree: null,
    featureRow: row,
  };
}

/** A section's rows as unified rows: its ideas' outline, then its plain epics, each in the payload's order. */
export function unifiedSection(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string | null): UnifiedRow[] {
  const { ideas, features } = sectionRows(plan, horizonId);
  return [...ideas.map((row) => ideaRow(row)), ...features.map((row) => epicRow(row))];
}

const isShipped = (row: UnifiedRow) => row.state === "shipped";

/**
 * Split top rows into the live ones and the shipped ones, subtree-aware: a shipped row keeps its
 * shipped rows under it, and every row under it that is not shipped (and is carried here) is lifted
 * out as a live top row, `Part of <the shipped parent>`, so a green shipped row never stands among
 * live work and no open work hides inside a shipped one.
 */
export function liftOpenFromShipped(rows: readonly UnifiedRow[]): { live: UnifiedRow[]; shipped: UnifiedRow[] } {
  const live: UnifiedRow[] = [];
  const shipped: UnifiedRow[] = [];
  // A shipped row keeps only its shipped parts; each open one under it (at any depth) goes to `out`, Part of the shipped row above it.
  const shippedPart = (row: UnifiedRow, out: UnifiedRow[]): UnifiedRow => {
    const kept: UnifiedRow[] = [];
    for (const child of row.children) {
      if (child.where !== null) continue;
      if (isShipped(child)) kept.push(shippedPart(child, out));
      else out.push({ ...liveRow(child), parentTitle: row.title });
    }
    return { ...row, children: kept };
  };
  // A live row keeps its parts; a shipped part of it keeps its shipped parts, and its open ones are lifted beside it.
  const liveRow = (row: UnifiedRow): UnifiedRow => ({
    ...row,
    children: row.children.flatMap((child) => {
      if (child.where !== null) return [child];
      if (!isShipped(child)) return [liveRow(child)];
      const lifted: UnifiedRow[] = [];
      return [shippedPart(child, lifted), ...lifted];
    }),
  });
  for (const row of rows) {
    if (!isShipped(row)) {
      live.push(liveRow(row));
      continue;
    }
    const lifted: UnifiedRow[] = [];
    shipped.push(shippedPart(row, lifted));
    live.push(...lifted);
  }
  return { live, shipped };
}

/** A horizon's rows by phase: what is moving, what is next, what is still being thought, and what shipped. */
export interface HorizonPhases {
  inProgress: UnifiedRow[];
  upNext: UnifiedRow[];
  exploring: UnifiedRow[];
  shipped: UnifiedRow[];
  /** More than one of the four holds rows: the page draws phase headings only then. */
  hasMultiplePhases: boolean;
}

/** The phase a live row is in: started or underway is in progress, raw and exploring are exploring, the rest is up next. */
function phaseOf(row: UnifiedRow): "inProgress" | "upNext" | "exploring" {
  if (row.underway || row.state === "started") return "inProgress";
  if (THINKING_STATES.has(row.state)) return "exploring";
  return "upNext";
}

/**
 * A horizon's rows split by phase, in plan order within each (ideas, then plain epics), with
 * shipped work subtree-aware (`liftOpenFromShipped`). Rows carried elsewhere stay where the tree
 * puts them, dimmed under their parent.
 */
export function horizonPhases(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string): HorizonPhases {
  const { live, shipped } = liftOpenFromShipped(unifiedSection(plan, horizonId));
  const phases: HorizonPhases = { inProgress: [], upNext: [], exploring: [], shipped, hasMultiplePhases: false };
  for (const row of live) phases[phaseOf(row)].push(row);
  phases.hasMultiplePhases = [phases.inProgress, phases.upNext, phases.exploring, phases.shipped].filter((list) => list.length > 0).length > 1;
  return phases;
}

/** A section's counts, from its top rows: the same numbers on one workspace's Roadmap and on All workspaces. */
export interface SectionCounts {
  /** Top rows that have not shipped: what the section's header says it holds. */
  open: number;
  inProgress: number;
  upNext: number;
  exploring: number;
  shipped: number;
}

export function horizonCounts(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string): SectionCounts {
  const phases = horizonPhases(plan, horizonId);
  return {
    open: phases.inProgress.length + phases.upNext.length + phases.exploring.length,
    inProgress: phases.inProgress.length,
    upNext: phases.upNext.length,
    exploring: phases.exploring.length,
    shipped: phases.shipped.length,
  };
}

/** The Roadmap's horizons, grouped as the page draws them. */
export interface RoadmapHorizons {
  /** On the Roadmap: planned, active, waiting for approval, all landed but held, and archived ones that reopened. */
  open: HorizonData[];
  /** Shipped and not archived: done, waiting for the person to archive them. */
  finished: HorizonData[];
  /** Archived and finished with, holding what they delivered: History. */
  archived: HorizonData[];
  /** Archived and finished with, holding nothing: History's unused ones. */
  unused: HorizonData[];
}

/** Whether a horizon holds anything: members, ideas it carries, or plain epics on it. */
function holdsAnything(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizon: HorizonData): boolean {
  return horizon.memberCount > 0 || horizon.ideaCount > 0 || sectionHolds(plan, horizon.id);
}

export function roadmapHorizons(plan: Pick<PlanData, "ideas" | "horizons" | "features">): RoadmapHorizons {
  const groups: RoadmapHorizons = { open: [], finished: [], archived: [], unused: [] };
  for (const horizon of plan.horizons) {
    if (horizon.effectivelyArchived) (holdsAnything(plan, horizon) ? groups.archived : groups.unused).push(horizon);
    // Finished only while not archived: a reopened archived horizon stays open, with its Reopened mark.
    else if (!horizon.archived && !horizon.awaitingApproval && horizon.shipped) groups.finished.push(horizon);
    else groups.open.push(horizon);
  }
  return groups;
}

/** The horizons work may be moved onto from a move menu, a drop or a bulk move: none archived, none shipped. */
export function moveTargetHorizons(plan: Pick<PlanData, "horizons">): HorizonData[] {
  return plan.horizons.filter((horizon) => !horizon.archived && !(horizon.shipped && !horizon.awaitingApproval));
}

/** How long nothing may change under an open feature before Not scheduled calls it quiet. */
export const QUIET_DAYS = 30;

/** Whole days from `iso` to `today` (YYYY-MM-DD), never negative. */
export function daysSince(iso: string, today: string): number {
  const from = Date.parse(`${iso.slice(0, 10)}T00:00:00.000Z`);
  const to = Date.parse(`${today}T00:00:00.000Z`);
  return Number.isNaN(from) || Number.isNaN(to) ? 0 : Math.max(0, Math.round((to - from) / 86_400_000));
}

export interface NotScheduledOptions {
  /** Ideas, plain epics or both (the default). */
  origin?: "all" | "ideas" | "epics";
  /** Plain epics linked to an idea only as research: left out unless asked for. */
  includeResearch?: boolean;
  /** Leave out the plain epics a plain milestone holds (else they are their own bucket). */
  withoutMilestone?: boolean;
  /** Newest activity first (the default), oldest created first, or by title. */
  sort?: "activity" | "oldest" | "title";
  /** A title holding it, or a ticket or idea number; a whole number's match leads. */
  query?: string;
}

/** Not scheduled, open work only, in the buckets the page draws. Nothing shipped or dropped is in any. */
export interface NotScheduledBuckets {
  /** Work under it is being done now, or it is started and moving. */
  inProgress: UnifiedRow[];
  /** Shaped ideas, ready for a horizon. */
  shaped: UnifiedRow[];
  /** Plain epics nothing under has begun. */
  notStarted: UnifiedRow[];
  /** Open, nothing underway, and nothing changed for `QUIET_DAYS` days. */
  quiet: UnifiedRow[];
  /** Plain epics a plain milestone holds: grouped elsewhere already. */
  inMilestone: UnifiedRow[];
  /** Every open top row the options keep, the query aside: the one count Not scheduled's header prints on both pages. */
  totalOpen: number;
  /** Research-only plain epics left out (`includeResearch` false). */
  researchHiddenCount: number;
}

/** Whether a row matches a query: a whole ticket or idea number (2), a title holding it (1), or neither (0). */
function matchRank(row: UnifiedRow, query: string): 0 | 1 | 2 {
  const q = query.trim().toLowerCase();
  if (q === "") return 1;
  const refs = row.item.kind === "idea" ? [row.item.idea.identifier, row.item.idea.number] : [row.item.feature.identifier];
  if (refs.some((ref) => ref?.toLowerCase() === q)) return 2;
  return row.title.toLowerCase().includes(q) ? 1 : 0;
}

function sortRows(rows: UnifiedRow[], sort: NonNullable<NotScheduledOptions["sort"]>, query: string): UnifiedRow[] {
  const by =
    sort === "title"
      ? (a: UnifiedRow, b: UnifiedRow) => a.title.localeCompare(b.title)
      : sort === "oldest"
        ? (a: UnifiedRow, b: UnifiedRow) => a.createdAt.localeCompare(b.createdAt)
        : (a: UnifiedRow, b: UnifiedRow) => b.lastActivityAt.localeCompare(a.lastActivityAt);
  return [...rows].sort((a, b) => matchRank(b, query) - matchRank(a, query) || by(a, b) || a.key.localeCompare(b.key));
}

/**
 * Strip what a Not scheduled row should not drag in: rows carried on another horizon, and shipped
 * or dropped ones under it; an open row under one of those is lifted into its place, Part of it.
 */
export function openOnly(row: UnifiedRow): UnifiedRow {
  const lift = (child: UnifiedRow): UnifiedRow[] => {
    if (child.where !== null) return [];
    if (child.state !== "shipped" && child.state !== "dropped") return [openOnly(child)];
    return child.children.flatMap(lift).map((open) => (open.parentTitle === null ? { ...open, parentTitle: child.title } : open));
  };
  return { ...row, children: row.children.flatMap(lift) };
}

/**
 * Not scheduled as open work: ideas no horizon carries that delivery tracks (shaped, started) and
 * plain epics on no horizon, never anything shipped (that is History's, `shippedWithoutHorizon`)
 * or dropped; open work inside a shipped parent is lifted out (`liftOpenFromShipped`). Research-only
 * plain epics are left out unless asked for, and those a plain milestone holds are their own bucket
 * (or left out with `withoutMilestone`). Each bucket newest activity first by default.
 */
export function notScheduledBuckets(plan: Pick<PlanData, "ideas" | "horizons" | "features" | "today">, options: NotScheduledOptions = {}): NotScheduledBuckets {
  const origin = options.origin ?? "all";
  const query = options.query ?? "";
  const { live } = liftOpenFromShipped(unifiedSection(plan, null));
  const out: NotScheduledBuckets = { inProgress: [], shaped: [], notStarted: [], quiet: [], inMilestone: [], totalOpen: 0, researchHiddenCount: 0 };
  for (const raw of live) {
    if (raw.state === "dropped") continue;
    const row = openOnly(raw);
    if (origin !== "all" && (origin === "ideas") !== (row.item.kind === "idea")) continue;
    const epic = row.item.kind === "epic" ? row.item.feature : null;
    if (epic?.researchOnly && options.includeResearch !== true) {
      out.researchHiddenCount += 1;
      continue;
    }
    if (epic?.milestone && options.withoutMilestone === true) continue;
    out.totalOpen += 1;
    if (matchRank(row, query) === 0) continue;
    if (epic?.milestone) out.inMilestone.push(row);
    else if (row.underway) out.inProgress.push(row);
    else if (daysSince(row.lastActivityAt, plan.today) >= QUIET_DAYS) out.quiet.push(row);
    else if (row.state === "started") out.inProgress.push(row);
    else if (row.state === "shaped") out.shaped.push(row);
    else out.notStarted.push(row);
  }
  const sort = options.sort ?? "activity";
  for (const bucket of ["inProgress", "shaped", "notStarted", "quiet", "inMilestone"] as const) out[bucket] = sortRows(out[bucket], sort, query);
  return out;
}

/**
 * History's *Shipped without a horizon*: the shipped ideas no horizon carries and the shipped plain
 * epics on none, each with its shipped rows under it as the tree has them, newest shipped first.
 */
export function shippedWithoutHorizon(plan: Pick<PlanData, "ideas" | "horizons" | "features">): UnifiedRow[] {
  const { shipped } = liftOpenFromShipped(unifiedSection(plan, null));
  return [...shipped].sort((a, b) => (b.shippedAt ?? "").localeCompare(a.shippedAt ?? "") || a.key.localeCompare(b.key));
}

/** What History's search finds: archived horizons by name or number, and features in them or shipped without one. */
export interface ArchivedMatches {
  horizons: HorizonData[];
  features: Array<{ horizon: HorizonData | null; row: UnifiedRow }>;
}

/** Every row of a tree, top rows and the rows under them. */
function everyRow(rows: readonly UnifiedRow[]): UnifiedRow[] {
  return rows.flatMap((row) => [row, ...everyRow(row.children)]);
}

/**
 * Search History: archived horizons whose name holds the query or whose number it is, and the
 * features inside archived horizons or shipped without a horizon whose title holds it or whose
 * ticket or idea number it is. A whole number's match leads; nothing for an empty query.
 */
export function searchArchivedMatches(plan: Pick<PlanData, "ideas" | "horizons" | "features">, query: string): ArchivedMatches {
  const q = query.trim().toLowerCase();
  if (q === "") return { horizons: [], features: [] };
  const archived = plan.horizons.filter((horizon) => horizon.effectivelyArchived);
  const horizonRank = (horizon: HorizonData) => (horizon.identifier.toLowerCase() === q ? 2 : horizon.name.toLowerCase().includes(q) ? 1 : 0);
  const horizons = archived.filter((horizon) => horizonRank(horizon) > 0).sort((a, b) => horizonRank(b) - horizonRank(a));
  const found: Array<{ horizon: HorizonData | null; row: UnifiedRow; rank: number }> = [];
  const take = (horizon: HorizonData | null, rows: readonly UnifiedRow[]) => {
    for (const row of everyRow(rows)) {
      if (row.where !== null) continue;
      const rank = matchRank(row, q);
      if (rank > 0) found.push({ horizon, row, rank });
    }
  };
  for (const horizon of archived) take(horizon, unifiedSection(plan, horizon.id));
  take(null, shippedWithoutHorizon(plan));
  // A match inside another match's rows is drawn there already: it is not listed twice.
  const inside = new Set(found.flatMap(({ row }) => everyRow(row.children).map((child) => child.key)));
  const seen = new Set<string>();
  const features = found
    .sort((a, b) => b.rank - a.rank)
    .filter(({ row }) => !inside.has(row.key))
    .filter(({ row }) => (seen.has(row.key) ? false : (seen.add(row.key), true)))
    .map(({ horizon, row }) => ({ horizon, row }));
  return { horizons, features };
}
