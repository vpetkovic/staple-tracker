/**
 * THE GRAPH'S LEGEND, in the unified workflow's grammar (design/web-ui.md, Graph).
 *
 * It lists only what is on the canvas: the edge kinds present, Behind its source when an edge
 * is, May be behind (a dashed pill) when a source has a draft past a line, Planned when a planned row is, and Outside this feature (or milestone) when an outside node
 * is. A canvas of Blocks edges alone keeps the two lines Tasks › Graph always had: what the
 * picture means in one sentence, then the line style in plain words.
 */
import type { GraphEdgeKind } from "@/lib/types";
import type { CanvasLink } from "./graph-canvas";
import type { CanvasNode } from "./graph-clusters";

/** The legend's word for each edge kind, in the order the legend lists them. */
export const EDGE_KIND_LABELS: ReadonlyArray<{ kind: GraphEdgeKind; label: string }> = [
  { kind: "blocks", label: "Blocks" },
  { kind: "contract", label: "Contract" },
  { kind: "verified", label: "Verified with" },
  { kind: "affects", label: "May affect" },
];

/** What is on the canvas, for the legend: the kinds, and whether anything is behind, planned or outside. */
export interface LegendFacts {
  kinds: ReadonlySet<GraphEdgeKind>;
  behind: boolean;
  /** A line whose source has a draft past it: May be behind, a dashed neutral pill. */
  mayBeBehind?: boolean;
  planned: boolean;
  outside: boolean;
}

export function legendFacts(nodes: readonly CanvasNode[], links: readonly CanvasLink[]): LegendFacts {
  const kinds = new Set<GraphEdgeKind>(links.map((link) => link.kind ?? "blocks"));
  const tasks = nodes.flatMap((node) => (node.kind === "task" ? [node.task] : []));
  return {
    kinds,
    behind: links.some((link) => link.behind),
    mayBeBehind: links.some((link) => link.draft),
    planned: tasks.some((task) => task.planned),
    outside: tasks.some((task) => task.outside),
  };
}

function Swatch({ kind, behind = false }: { kind: GraphEdgeKind; behind?: boolean }) {
  return (
    <svg width="22" height="8" aria-hidden>
      <line x1="0" y1="4" x2="16" y2="4" className={`staple-graph-swatch kind-${kind}${behind ? " behind" : ""}`} />
      <path d="M16 1 L21 4 L16 7 Z" className={`staple-graph-swatch-head${behind ? " behind" : ""}`} fill="currentColor" />
    </svg>
  );
}

export function EdgeLegend({
  facts,
  outsideOf,
  sentence,
}: {
  facts: LegendFacts;
  /** What "outside" is outside of: "this feature", "this milestone". */
  outsideOf: string;
  /** The first line, when the legend has one (Tasks › Graph). */
  sentence?: string;
}) {
  const kinds = EDGE_KIND_LABELS.filter((entry) => facts.kinds.has(entry.kind));
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-1 py-2" data-graph-legend="grammar">
      {sentence ? <p className="text-body text-foreground">{sentence}</p> : null}
      <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-muted-foreground">
        {kinds.map((entry) => (
          <li key={entry.kind} className="flex items-center gap-1.5" data-legend-kind={entry.kind}>
            <span className="text-[var(--ds-gray-700)] dark:text-[var(--ds-gray-600)]">
              <Swatch kind={entry.kind} />
            </span>
            {entry.label}
          </li>
        ))}
        {facts.behind ? (
          <li className="flex items-center gap-1.5 text-[var(--plain-tight-fg)]" data-legend-kind="behind">
            <Swatch kind="blocks" behind />
            Behind its source
          </li>
        ) : null}
        {facts.mayBeBehind ? (
          <li className="flex items-center gap-1.5" data-legend-kind="may-be-behind">
            <span aria-hidden className="rev" data-state="may_be_behind">draft</span>
            May be behind
            <span className="text-text-tertiary">a draft, not released</span>
          </li>
        ) : null}
        {facts.planned ? (
          <li className="flex items-center gap-1.5" data-legend-kind="planned">
            <span aria-hidden className="size-3 rounded-full border border-dashed border-text-tertiary" />
            Planned
          </li>
        ) : null}
        {facts.outside ? (
          <li className="flex items-center gap-1.5" data-legend-kind="outside">
            <span aria-hidden className="h-2.5 w-4 rounded-[3px] border border-dashed border-text-tertiary opacity-60" />
            Outside {outsideOf}
          </li>
        ) : null}
        <li className="text-muted-foreground/80 pointer-coarse:hidden" data-graph-hint="pointer">
          Point at a task, or select it, to light up everything it waits on.
        </li>
      </ul>
    </div>
  );
}
