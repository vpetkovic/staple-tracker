/**
 * Which rows a queue section draws, given what is folded and paged: the plan entries, each with
 * the findings riding ahead of it, its note and (open) expansion; then the follow-up band; then
 * the band after the plan. The keys are the page's one roving list. Pure; `queue-lines.test.ts`
 * pins it.
 */
import type { EffectiveQueueRow, IssueKind, IssueRow, QueueView } from "@/lib/types";
import type { PlanRow } from "./queue-model";
import { BAND_PAGE, coveredBy, EXPANSION_PAGE, expansionLines, paged } from "./queue-words";

/** A row's key in the page's roving list: its workspace, where it sits, and its reference. */
export type RowPlace = "entry" | "rider" | "nested" | "follow_up" | "band";

export function rowKey(workspace: string, place: RowPlace, identifier: string): string {
  return `${workspace}|${place}|${identifier}`;
}

/** What the reader folded, opened and paged in one section. View state; never written anywhere. */
export interface SectionFolds {
  /** Containers start open on a workspace page and folded on All workspaces. */
  containersOpen: boolean;
  /** Containers the reader flipped away from that default. */
  flipped: ReadonlySet<string>;
  /** Containers showing every row instead of the first page. */
  whole: ReadonlySet<string>;
  /** The band after the plan: null means its default (open only with no plan, on a workspace page). */
  bandOpen: boolean | null;
  bandWhole: boolean;
  /** The follow-up band: open unless the reader folded it. Its own fold and paging, apart from the band after it. */
  followUpsOpen: boolean;
  followUpsWhole: boolean;
}

export const NO_FOLDS: SectionFolds = {
  containersOpen: true,
  flipped: new Set(),
  whole: new Set(),
  bandOpen: null,
  bandWhole: false,
  followUpsOpen: true,
  followUpsWhole: false,
};

export function isContainerOpen(folds: SectionFolds, identifier: string): boolean {
  return folds.containersOpen !== folds.flipped.has(identifier);
}

export interface TaskLine {
  kind: "task";
  key: string;
  row: EffectiveQueueRow;
  /** The next pick's own row. */
  isNext: boolean;
}

export interface CaptionLine {
  kind: "caption";
  key: string;
  identifier: string;
  title: string;
  issueKind: IssueKind;
}

/** A milestone stream's caption: its name, and for another workspace's stream where its work is taken. */
export interface StreamLine {
  kind: "stream";
  key: string;
  name: string;
  workspace: string | null;
  foreign: boolean;
}

export interface MoreLine {
  /** Every row there is, the page size, and whether every row is shown. */
  total: number;
  page: number;
  whole: boolean;
  /** The next pick is among the rows it hides. */
  holdsNext: boolean;
}

export interface EntryBlock {
  key: string;
  /** 0-based plan index: what `move(from, to)` takes. */
  index: number;
  plan: PlanRow;
  /** It expands to tasks: a fold arrow, a roll-up, rows under it. */
  container: boolean;
  open: boolean;
  /** Its work came out of an earlier entry. */
  covered: { position: number; via: string; identifier: string } | null;
  /** The next pick is this entry's own row. */
  isNext: boolean;
  /** The next pick is inside this container while it is folded. */
  holdsNext: boolean;
  /** Findings blocking this entry's work, drawn above it: always shown, never dragged. */
  riders: TaskLine[];
  children: Array<TaskLine | CaptionLine | StreamLine>;
  more: MoreLine | null;
}

export interface BandBlock {
  open: boolean;
  total: number;
  /** Number of blocker riders included in this band (so Follow-ups heading can distinguish follow-ups vs blockers). */
  riders: number;
  rows: TaskLine[];
  more: MoreLine | null;
}

export interface SectionLayout {
  entries: EntryBlock[];
  /** The follow-up band, between the plan and the band after it; null when it has no rows. */
  followUps: BandBlock | null;
  band: BandBlock | null;
  /** Every focusable row, in page order. */
  keys: string[];
}

export interface SectionInput {
  workspace: string;
  view: Pick<QueueView, "effective" | "entries">;
  rows: readonly PlanRow[];
  /** The follow-up band's rows; absent or empty when the workspace has none. */
  followUps?: readonly EffectiveQueueRow[];
  unqueued: readonly EffectiveQueueRow[];
  next: EffectiveQueueRow | null;
  known: ReadonlyMap<string, IssueRow>;
}

/**
 * Displayed expansion of a container entry: structural tasks merged with any blocker riders
 * targeting tasks inside the container, sorted by effective position so displayed order is
 * strictly monotonic. Structural `plan.expansion` stays separate for rollups.
 */
function displayExpansion(plan: PlanRow): readonly EffectiveQueueRow[] {
  if (plan.expansion.length === 0) return [];
  if (plan.riders.length === 0) return plan.expansion;
  return [...plan.expansion, ...plan.riders].sort((a, b) => a.position - b.position);
}

export function sectionLayout(input: SectionInput, folds: SectionFolds, workspace = input.workspace): SectionLayout {
  const nextId = input.next?.issueId ?? null;
  const keys: string[] = [];
  const entries = input.rows.map((plan, index): EntryBlock => {
    const identifier = plan.entry.identifier;
    const container = plan.expansion.length > 0;
    const expanded = displayExpansion(plan);
    const open = container && isContainerOpen(folds, identifier);
    const covered = container || plan.effective ? null : coveredBy(plan.entry, input.view);
    const key = rowKey(workspace, "entry", identifier);
    // Direct-leaf riders sit immediately above their entry; container riders merge into the
    // expansion in monotonic effective-position order.
    const riders = container
      ? []
      : plan.riders.map((row): TaskLine => {
          const riderKey = rowKey(workspace, "rider", row.identifier);
          keys.push(riderKey);
          return { kind: "task", key: riderKey, row, isNext: row.issueId === nextId };
        });
    keys.push(key);
    const children: Array<TaskLine | CaptionLine | StreamLine> = [];
    let more: MoreLine | null = null;
    if (open) {
      const whole = folds.whole.has(identifier);
      const shown = paged(expanded, EXPANSION_PAGE, whole);
      for (const line of expansionLines(shown, identifier, input.known)) {
        if (line.kind === "caption") {
          children.push({ kind: "caption", key: `${key}|${line.identifier}|${children.length}`, identifier: line.identifier, title: line.title, issueKind: line.issueKind });
        } else if (line.kind === "stream") {
          children.push({ kind: "stream", key: `${key}|stream|${line.key}|${children.length}`, name: line.name, workspace: line.workspace, foreign: line.foreign });
        } else {
          const taskKey = rowKey(workspace, "nested", line.row.identifier);
          keys.push(taskKey);
          children.push({ kind: "task", key: taskKey, row: line.row, isNext: line.row.issueId === nextId });
        }
      }
      if (expanded.length > EXPANSION_PAGE) {
        more = { total: expanded.length, page: EXPANSION_PAGE, whole, holdsNext: !whole && hides(expanded, EXPANSION_PAGE, nextId) };
      }
    }
    return {
      key,
      index,
      plan,
      container,
      open,
      covered,
      isNext: !container && plan.effective !== null && plan.effective.issueId === nextId,
      holdsNext: container && !open && expanded.some((row) => row.issueId === nextId),
      riders,
      children,
      more,
    };
  });

  const bandOf = (list: readonly EffectiveQueueRow[], place: "follow_up" | "band", open: boolean, whole: boolean): BandBlock | null => {
    if (list.length === 0) return null;
    const rows: TaskLine[] = [];
    if (open) {
      for (const row of paged(list, BAND_PAGE, whole)) {
        const key = rowKey(workspace, place, row.identifier);
        keys.push(key);
        rows.push({ kind: "task", key, row, isNext: row.issueId === nextId });
      }
    }
    return {
      open,
      total: list.length,
      riders: list.filter((row) => Boolean(row.ridesWith)).length,
      rows,
      more: open && list.length > BAND_PAGE ? { total: list.length, page: BAND_PAGE, whole, holdsNext: !whole && hides(list, BAND_PAGE, nextId) } : null,
    };
  };
  const followUps = bandOf(input.followUps ?? [], "follow_up", folds.followUpsOpen, folds.followUpsWhole);
  const band = bandOf(input.unqueued, "band", folds.bandOpen ?? (input.rows.length === 0 && folds.containersOpen), folds.bandWhole);
  return { entries, followUps, band, keys };
}

/** Whether the next pick is past the first page of a paged list. */
function hides(rows: readonly EffectiveQueueRow[], page: number, nextId: string | null): boolean {
  return nextId !== null && rows.slice(page).some((row) => row.issueId === nextId);
}

/**
 * What has to open for a task to be on the page: its container and that container's paging,
 * or the band and its paging. Null when the task is not in this section's order at all.
 */
export type Reveal =
  | { place: "entry"; identifier: string }
  | { place: "rider"; identifier: string }
  | { place: "nested"; entry: string; identifier: string; whole: boolean }
  | { place: "follow_up"; identifier: string; whole: boolean }
  | { place: "band"; identifier: string; whole: boolean };

export function revealOf(input: Pick<SectionInput, "rows" | "unqueued" | "followUps">, identifier: string): Reveal | null {
  // An entry that is its own row first; a duplicate entry's row lives under the earlier entry.
  for (const plan of input.rows) {
    if (plan.effective?.identifier === identifier) return { place: "entry", identifier };
  }
  // A direct-leaf rider is drawn above its entry whatever is folded.
  for (const plan of input.rows) {
    if (plan.expansion.length === 0 && plan.riders.some((row) => row.identifier === identifier)) return { place: "rider", identifier };
  }
  for (const plan of input.rows) {
    const expanded = displayExpansion(plan);
    const at = expanded.findIndex((row) => row.identifier === identifier);
    if (at >= 0) return { place: "nested", entry: plan.entry.identifier, identifier, whole: at >= EXPANSION_PAGE };
  }
  for (const plan of input.rows) {
    if (plan.entry.identifier === identifier) return { place: "entry", identifier };
  }
  const followUp = (input.followUps ?? []).findIndex((row) => row.identifier === identifier);
  if (followUp >= 0) return { place: "follow_up", identifier, whole: followUp >= BAND_PAGE };
  const at = input.unqueued.findIndex((row) => row.identifier === identifier);
  if (at >= 0) return { place: "band", identifier, whole: at >= BAND_PAGE };
  return null;
}

/** The folds with a reveal applied: the container opened and paged, or the band. */
export function withReveal(folds: SectionFolds, reveal: Reveal): SectionFolds {
  if (reveal.place === "entry" || reveal.place === "rider") return folds;
  if (reveal.place === "follow_up") return { ...folds, followUpsOpen: true, followUpsWhole: folds.followUpsWhole || reveal.whole };
  if (reveal.place === "band") return { ...folds, bandOpen: true, bandWhole: folds.bandWhole || reveal.whole };
  const flipped = new Set(folds.flipped);
  if (folds.containersOpen) flipped.delete(reveal.entry);
  else flipped.add(reveal.entry);
  const whole = new Set(folds.whole);
  if (reveal.whole) whole.add(reveal.entry);
  return { ...folds, flipped, whole };
}

/**
 * The row that takes a departed row's place, for the focus that left with it: the first row
 * after it that is still drawn, else the nearest before it. Rows that left with it (an entry's
 * tasks, a folded section's rows) are passed over. The row itself while it is still drawn;
 * null once nothing is.
 */
export function takesPlace(before: readonly string[], after: readonly string[], key: string): string | null {
  if (after.includes(key)) return key;
  const drawn = new Set(after);
  // When a row moved across bands (for example, Add moved the sole follow-up into the plan),
  // follow that same ticket in the same workspace before falling back to its old neighbours.
  const firstSep = key.indexOf("|");
  const lastSep = key.lastIndexOf("|");
  if (firstSep > 0 && lastSep > firstSep) {
    const ws = key.slice(0, firstSep);
    const identifier = key.slice(lastSep + 1);
    const promoted = rowKey(ws, "entry", identifier);
    if (drawn.has(promoted)) return promoted;
    const sameTicket = after.find((candidate) => candidate.startsWith(`${ws}|`) && candidate.endsWith(`|${identifier}`));
    if (sameTicket) return sameTicket;
  }
  const at = before.indexOf(key);
  if (at < 0) return null;
  for (let i = at + 1; i < before.length; i += 1) if (drawn.has(before[i]!)) return before[i]!;
  for (let i = at - 1; i >= 0; i -= 1) if (drawn.has(before[i]!)) return before[i]!;
  return null;
}

export function revealKey(workspace: string, reveal: Reveal): string {
  return rowKey(workspace, reveal.place, reveal.identifier);
}
