/**
 * A horizon's tree as the outline draws it: the rows that are visible, in order, once groups
 * are folded or open and a parent's shipped leaves are gathered into one line; and what a key
 * does on a focused row. Pure, so it is pinned without a DOM. It computes no number: the rows
 * and their order are `planTree()`'s.
 */
import type { TreeRow } from "./plan-tree";
import type { UnifiedRow } from "./roadmap-model";

/** One visible line of the outline: an idea's row, or a parent's shipped leaves gathered into one. */
export type OutlineEntry =
  | { kind: "row"; key: string; row: TreeRow; depth: number; parent: string | null; open: boolean | null }
  | { kind: "shipped"; key: string; rows: TreeRow[]; depth: number; parent: string };

export interface OutlineState {
  /** Whether a group shows its sub-ideas. */
  isOpen: (id: string) => boolean;
  /** Parents whose shipped leaves the person opened. */
  shipOpen: ReadonlySet<string>;
  /** A focus or filter text is on: nothing is folded away. */
  unfold: boolean;
}

/** The key of the line that gathers a parent's shipped leaves. */
export const shippedKey = (parent: string) => `shipped:${parent}`;

/**
 * The visible lines, in plan order. A group's sub-ideas follow it while it is open. Two or more
 * shipped leaves under one parent are one line, ahead of the rest, until that line is opened;
 * a filter or focus folds nothing, so each shows on its own.
 */
export function outlineEntries(rows: readonly TreeRow[], state: OutlineState): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  const walk = (row: TreeRow, depth: number, parent: string | null) => {
    const id = row.idea.id;
    const folds = row.children.length > 0;
    const open = folds ? state.unfold || state.isOpen(id) : null;
    out.push({ kind: "row", key: id, row, depth, parent, open });
    if (!open) return;
    const shipped = row.children.filter((child) => child.idea.state === "shipped" && child.children.length === 0);
    const gather = shipped.length >= 2 && !state.unfold && !state.shipOpen.has(id);
    if (gather) out.push({ kind: "shipped", key: shippedKey(id), rows: shipped, depth: depth + 1, parent: id });
    for (const child of row.children) if (!(gather && shipped.includes(child))) walk(child, depth + 1, id);
  };
  for (const row of rows) walk(row, 0, null);
  return out;
}

/** What a key does on the focused line: move focus to another line, open or fold a group, open the idea. */
export type OutlineMove = { focus: string } | { toggle: string } | { shipOpen: string } | { activate: string } | null;

/**
 * `folds` is false while a focus or filter is on: every group is shown open and nothing can fold,
 * so Left and Right only move focus (to the parent, to the first sub-idea).
 */
export function outlineKey(entries: readonly OutlineEntry[], current: string, key: string, folds = true): OutlineMove {
  const index = entries.findIndex((entry) => entry.key === current);
  if (index === -1) return null;
  const entry = entries[index]!;
  switch (key) {
    case "ArrowDown":
      return index < entries.length - 1 ? { focus: entries[index + 1]!.key } : null;
    case "ArrowUp":
      return index > 0 ? { focus: entries[index - 1]!.key } : null;
    case "Home":
      return { focus: entries[0]!.key };
    case "End":
      return { focus: entries[entries.length - 1]!.key };
    case "ArrowRight":
      if (entry.kind === "shipped") return { shipOpen: entry.parent };
      if (entry.open === false && folds) return { toggle: entry.key };
      // An open group: to its first sub-idea, which is the next line.
      if (entry.open === true && entries[index + 1]) return { focus: entries[index + 1]!.key };
      return null;
    case "ArrowLeft":
      if (entry.kind === "row" && entry.open === true && folds) return { toggle: entry.key };
      return entry.parent === null ? null : { focus: entry.parent };
    case "Enter":
    case " ":
      return entry.kind === "shipped" ? { shipOpen: entry.parent } : { activate: entry.key };
    default:
      return null;
  }
}

// ---------- Features (unified workflow): the one row's outline, behind `PlanTree`'s `track` ----------

/** A run of a section's rows under one phase heading; `label` null draws none (a section with one phase). */
export interface FeatureGroup {
  key: string;
  label: string | null;
  /** Beside the heading's count: "2 being worked on now". */
  note?: string | null;
  /** Quiet words beside the count: "started, with no horizon". */
  hint?: string | null;
  rows: UnifiedRow[];
  /** History: what is settled lists every row under it in place, the shipped ones too; no shipped line. */
  settled?: boolean;
  /** Every row the group holds, when `rows` shows only the first of them: the heading counts this. */
  total?: number;
  /** A quiet link after a capped group's rows: "2 more shaped". */
  more?: string | null;
}

/**
 * One visible line of a Features outline: a phase heading (never focused), a feature's row, or a
 * shipped line that gathers shipped rows until it is opened ("6 shipped features" for a section,
 * "1 shipped part" under a live parent). A row opened from a shipped line is `shipped`: it is
 * drawn on the sunken surface and is never dragged.
 */
export type FeatureEntry =
  | { kind: "group"; key: string; label: string; count: number; note: string | null; hint: string | null }
  | { kind: "more"; key: string; group: string; text: string }
  | { kind: "row"; key: string; row: UnifiedRow; depth: number; parent: string | null; open: boolean | null; shipped: boolean }
  | { kind: "shipped"; key: string; parent: string | null; count: number; depth: number; open: boolean; part: boolean };

export interface FeatureOutlineState {
  /** Whether a parent shows the rows under it, by its row key. */
  isOpen: (key: string) => boolean;
  /** Whether a shipped line is open, by its key (`shippedLineKey`). */
  shippedOpen: (key: string) => boolean;
  /** A focus or filter is on: nothing folds, every shipped line is open. */
  unfold: boolean;
  /** The depth top rows start at: 1 under a horizon's own line in History. */
  base?: number;
}

/** The key of the shipped line under a live parent (its row key), or a section's own (`null`). */
export const shippedLineKey = (parent: string | null) => `shipped:${parent ?? "section"}`;

const isShippedRow = (row: UnifiedRow) => row.state === "shipped" && row.where === null;
const newestFirst = (rows: readonly UnifiedRow[]) => [...rows].sort((a, b) => (b.shippedAt ?? "").localeCompare(a.shippedAt ?? "") || a.key.localeCompare(b.key));

/**
 * The visible lines, in order: each group's heading (when it has a label) and its rows, each
 * parent's live rows under it while it is open, then its shipped rows gathered into one line that
 * never moves (they open below it, newest first); last, the section's shipped line and its rows.
 * No shipped row is ever drawn among live ones.
 */
export function featureEntries(groups: readonly FeatureGroup[], shipped: readonly UnifiedRow[], state: FeatureOutlineState): FeatureEntry[] {
  const out: FeatureEntry[] = [];
  const shippedLine = (rows: readonly UnifiedRow[], parent: string | null, depth: number) => {
    const key = shippedLineKey(parent);
    const open = state.unfold || state.shippedOpen(key);
    out.push({ kind: "shipped", key, parent, count: rows.length, depth, open, part: parent !== null });
    // Its rows sit at its own depth: a section's shipped features are top rows, a parent's shipped parts its parts.
    if (open) for (const row of newestFirst(rows)) walk(row, depth, key, true);
  };
  const walk = (row: UnifiedRow, depth: number, parent: string | null, inShipped: boolean, settled = false) => {
    const inline = inShipped || settled;
    const live = inline ? row.children : row.children.filter((child) => !isShippedRow(child));
    const done = inline ? [] : row.children.filter(isShippedRow);
    const folds = row.children.length > 0;
    const open = folds ? state.unfold || state.isOpen(row.key) : null;
    out.push({ kind: "row", key: row.key, row, depth, parent, open, shipped: inShipped });
    if (!open) return;
    for (const child of live) walk(child, depth + 1, row.key, inShipped, settled);
    if (done.length > 0) shippedLine(done, row.key, depth + 1);
  };
  const base = state.base ?? 0;
  for (const group of groups) {
    if (group.rows.length === 0) continue;
    if (group.label !== null) out.push({ kind: "group", key: `group:${group.key}`, label: group.label, count: group.total ?? group.rows.length, note: group.note ?? null, hint: group.hint ?? null });
    for (const row of group.rows) walk(row, base, null, false, group.settled === true);
    if (group.more) out.push({ kind: "more", key: `more:${group.key}`, group: group.key, text: group.more });
  }
  if (shipped.length > 0) shippedLine(shipped, null, base);
  return out;
}

/** What a key does on a focused Features line: move focus, fold or unfold (a parent or a shipped line), or open the row. */
export type FeatureMove = { focus: string } | { toggle: string } | { activate: string } | null;

/** Arrows walk every row and shipped line, across phase headings; Left and Right fold or step; Enter opens. */
export function featureKey(entries: readonly FeatureEntry[], current: string, key: string, folds = true): FeatureMove {
  const lines = entries.filter((entry): entry is Extract<FeatureEntry, { kind: "row" | "shipped" }> => entry.kind === "row" || entry.kind === "shipped");
  const index = lines.findIndex((entry) => entry.key === current);
  if (index === -1) return null;
  const entry = lines[index]!;
  const toggles = entry.kind === "shipped" || entry.open !== null;
  switch (key) {
    case "ArrowDown":
      return index < lines.length - 1 ? { focus: lines[index + 1]!.key } : null;
    case "ArrowUp":
      return index > 0 ? { focus: lines[index - 1]!.key } : null;
    case "Home":
      return { focus: lines[0]!.key };
    case "End":
      return { focus: lines[lines.length - 1]!.key };
    case "ArrowRight":
      if (toggles && entry.open === false && folds) return { toggle: entry.key };
      if (toggles && entry.open === true && lines[index + 1]) return { focus: lines[index + 1]!.key };
      return null;
    case "ArrowLeft":
      if (toggles && entry.open === true && folds) return { toggle: entry.key };
      return entry.parent === null ? null : { focus: entry.parent };
    case "Enter":
      return entry.kind === "shipped" ? (folds ? { toggle: entry.key } : null) : { activate: entry.key };
    default:
      return null;
  }
}
