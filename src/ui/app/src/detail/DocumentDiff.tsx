/**
 * Presentation for a revision diff. The line diff is ./diff.ts (pure); this file decides what a
 * changed line looks like, and marks the words that changed inside it.
 *
 * Colour comes from the theme token sheet, never a hex: additions borrow the "this landed"
 * green, deletions the "this is gone" red. A whole changed line gets a light wash; the words
 * that changed inside it get a stronger one, so an edit reads as the words it touched.
 *
 * Side by side needs two 40-character columns. Under that width (a narrow drawer, a phone) the
 * diff is one column whatever was chosen, by a container query on the diff's own width.
 *
 * The layout and "show unchanged" are this view's own state; the caller keys it by the compared
 * range, so choosing other revisions starts from one column with the unchanged lines folded.
 */
import { diffWordsWithSpace } from "diff";
import { useMemo, useState, type ReactNode } from "react";
import {
  collapse,
  isSkip,
  type DocumentDiff as Diff,
  type SkipRow,
  type SplitRow,
  type UnifiedRow,
} from "./diff";
import { cn } from "./parts";

const ADD_LINE = "bg-[color-mix(in_oklab,var(--status-task-icon-done)_11%,var(--card))]";
const DEL_LINE = "bg-[color-mix(in_oklab,var(--status-task-blocked)_9%,var(--card))]";
const ADD_MARK = "rounded-[2px] bg-[color-mix(in_oklab,var(--status-task-icon-done)_30%,transparent)] text-inherit";
const DEL_MARK = "rounded-[2px] bg-[color-mix(in_oklab,var(--status-task-blocked)_26%,transparent)] text-inherit";

/** A piece of a changed line: `changed` pieces are the words this edit touched. */
interface Piece {
  text: string;
  changed: boolean;
}

/**
 * The words that changed between a removed line and the added line that replaced it. Null when
 * the two share nothing but spaces: then the whole line changed, and the line's wash says so.
 */
export function wordPieces(before: string, after: string): { left: Piece[]; right: Piece[] } | null {
  const parts = diffWordsWithSpace(before, after);
  if (!parts.some((part) => !part.added && !part.removed && part.value.trim())) return null;
  const left: Piece[] = [];
  const right: Piece[] = [];
  for (const part of parts) {
    if (part.added) right.push({ text: part.value, changed: true });
    else if (part.removed) left.push({ text: part.value, changed: true });
    else {
      left.push({ text: part.value, changed: false });
      right.push({ text: part.value, changed: false });
    }
  }
  return { left, right };
}

/**
 * In one column, a run of removed lines followed by a run of added lines is an edit: pair them
 * in order and mark the words that changed in each pair. Keyed by the row's index.
 */
function unifiedPieces(rows: Array<UnifiedRow | SkipRow>): Map<number, Piece[]> {
  const out = new Map<number, Piece[]>();
  let i = 0;
  while (i < rows.length) {
    const row = rows[i]!;
    if (isSkip(row) || row.kind !== "remove") {
      i += 1;
      continue;
    }
    const removed: number[] = [];
    while (i < rows.length && !isSkip(rows[i]) && (rows[i] as UnifiedRow).kind === "remove") removed.push(i++);
    const added: number[] = [];
    while (i < rows.length && !isSkip(rows[i]) && (rows[i] as UnifiedRow).kind === "add") added.push(i++);
    for (let n = 0; n < Math.min(removed.length, added.length); n += 1) {
      const pieces = wordPieces((rows[removed[n]!] as UnifiedRow).text, (rows[added[n]!] as UnifiedRow).text);
      if (!pieces) continue;
      out.set(removed[n]!, pieces.left);
      out.set(added[n]!, pieces.right);
    }
  }
  return out;
}

function Marked({ pieces, tone }: { pieces: Piece[]; tone: "add" | "remove" }) {
  return (
    <>
      {pieces.map((piece, i) =>
        piece.changed ? (
          <mark key={i} data-diff-word={tone} className={tone === "add" ? ADD_MARK : DEL_MARK}>
            {piece.text}
          </mark>
        ) : (
          <span key={i}>{piece.text}</span>
        ),
      )}
    </>
  );
}

const lineText = (text: string) => (text === "" ? " " : text);

function Gutter({ children }: { children: ReactNode }) {
  return <span className="pr-2 text-right text-text-tertiary select-none">{children}</span>;
}

function Sign({ kind }: { kind: UnifiedRow["kind"] }) {
  return (
    <span
      aria-hidden
      className={cn(
        "select-none",
        kind === "add" && "text-[var(--plain-ok-fg)]",
        kind === "remove" && "text-[var(--plain-risk-fg)]",
      )}
    >
      {kind === "add" ? "+" : kind === "remove" ? "−" : " "}
    </span>
  );
}

function SkipMarker({ row, onExpand }: { row: SkipRow; onExpand: () => void }) {
  return (
    <button
      type="button"
      onClick={onExpand}
      data-diff-skip={row.count}
      className="focus-ring-inset block w-full bg-surface-sunken px-3 py-0.5 text-left font-sans text-caption leading-5 text-text-tertiary transition-colors duration-150 hover:text-foreground"
    >
      {row.count} unchanged {row.count === 1 ? "line" : "lines"}
    </button>
  );
}

function UnifiedView({ rows, onExpand }: { rows: Array<UnifiedRow | SkipRow>; onExpand: () => void }) {
  const pieces = useMemo(() => unifiedPieces(rows), [rows]);
  return (
    <div data-diff-layout="unified">
      {rows.map((row, i) => {
        if (isSkip(row)) return <SkipMarker key={`s${i}`} row={row} onExpand={onExpand} />;
        const marked = pieces.get(i);
        return (
          <div
            key={i}
            data-diff-line={row.kind}
            className={cn(
              // Wrapped, not scrolled: a sideways-scrolling diff on a phone is one you cannot read.
              "grid grid-cols-[2.25rem_1rem_minmax(0,1fr)] pr-3",
              row.kind === "add" && ADD_LINE,
              row.kind === "remove" && DEL_LINE,
            )}
          >
            <Gutter>{row.kind === "add" ? row.newNo : (row.oldNo ?? "")}</Gutter>
            <Sign kind={row.kind} />
            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">
              {marked && row.kind !== "same" ? <Marked pieces={marked} tone={row.kind} /> : lineText(row.text)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Two columns, wrapped rather than scrolled, so a long line never paints over the other side.
 * The two cells share a grid row: the before and after of one line stay side by side.
 */
function SplitView({ rows, onExpand }: { rows: Array<SplitRow | SkipRow>; onExpand: () => void }) {
  return (
    <div data-diff-layout="split">
      {rows.map((row, i) => {
        if (isSkip(row)) return <SkipMarker key={`s${i}`} row={row} onExpand={onExpand} />;
        const pieces = row.changed && row.left && row.right ? wordPieces(row.left.text, row.right.text) : null;
        return (
          <div key={i} className="grid grid-cols-2 divide-x divide-border">
            <div className={cn("grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] pr-3", row.changed && row.left && DEL_LINE)}>
              <Gutter>{row.left?.no ?? ""}</Gutter>
              <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                {pieces ? <Marked pieces={pieces.left} tone="remove" /> : row.left ? lineText(row.left.text) : " "}
              </span>
            </div>
            <div className={cn("grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] pr-3", row.changed && row.right && ADD_LINE)}>
              <Gutter>{row.right?.no ?? ""}</Gutter>
              <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                {pieces ? <Marked pieces={pieces.right} tone="add" /> : row.right ? lineText(row.right.text) : " "}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The two-way switch drawn like the drawer's other segmented controls. */
function LayoutSwitch({ value, onChange }: { value: "unified" | "split"; onChange: (value: "unified" | "split") => void }) {
  const option = (id: "unified" | "split", label: string) => (
    <button
      type="button"
      aria-pressed={value === id}
      onClick={() => onChange(id)}
      className={cn(
        "focus-ring relative h-6 pointer-coarse:min-h-0 rounded-md px-2 text-label transition-colors duration-150",
        "pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']",
        value === id
          ? "bg-card font-medium text-foreground shadow-[0_1px_2px_var(--elevation-weak),0_0_0_1px_var(--border)]"
          : "text-text-secondary hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
  return (
    // Side by side needs width the narrow column does not have, so there the switch is not offered.
    <div role="group" aria-label="Diff layout" className="inline-flex gap-0.5 rounded-lg bg-surface-sunken p-0.5 @max-[36rem]/diff:hidden">
      {option("unified", "One column")}
      {option("split", "Side by side")}
    </div>
  );
}

export function DocumentDiff({
  diff,
  title,
  fromLabel,
  toLabel,
}: {
  diff: Diff;
  /** What heads the diff: the compared range, or the pickers that choose it. Defaults to "from → to". */
  title?: ReactNode;
  fromLabel: string;
  toLabel: string;
}) {
  const [layout, setLayout] = useState<"unified" | "split">("unified");
  const [expanded, setExpanded] = useState(false);
  const expand = () => setExpanded(true);
  const unified = useMemo(() => (expanded ? diff.unified : collapse(diff.unified)), [diff, expanded]);
  const split = useMemo(() => (expanded ? diff.split : collapse(diff.split)), [diff, expanded]);

  const head = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border bg-surface-sunken px-3 py-1.5 font-sans text-label text-text-secondary">
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">{title ?? `${fromLabel} → ${toLabel}`}</span>
      {diff.identical ? null : (
        <span className="text-text-tertiary" data-diff-stats="">
          · {diff.stats.added} {diff.stats.added === 1 ? "line" : "lines"} added, {diff.stats.removed} removed
        </span>
      )}
      {diff.identical ? null : (
        <span className="ml-auto flex items-center gap-1.5">
          {expanded ? (
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="focus-ring relative h-6 pointer-coarse:min-h-0 rounded-md px-2 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']"
            >
              Hide unchanged
            </button>
          ) : null}
          <LayoutSwitch value={layout} onChange={setLayout} />
        </span>
      )}
    </div>
  );

  return (
    <div className="@container/diff min-w-0" data-document-diff="">
      <div className="overflow-hidden rounded-[10px] border border-border bg-card">
        {head}
        {diff.identical ? (
          <p className="m-0 px-3 py-2.5 text-body text-text-secondary">
            {fromLabel} and {toLabel} are the same.
          </p>
        ) : (
          <div className="max-h-[32rem] overflow-y-auto font-mono text-[12px] leading-5">
            {layout === "split" ? (
              <>
                <div className="@max-[36rem]/diff:hidden">
                  <SplitView rows={split} onExpand={expand} />
                </div>
                <div className="@min-[36rem]/diff:hidden">
                  <UnifiedView rows={unified} onExpand={expand} />
                </div>
              </>
            ) : (
              <UnifiedView rows={unified} onExpand={expand} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
