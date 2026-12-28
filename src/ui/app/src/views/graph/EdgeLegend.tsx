/**
 * THE GRAPH'S KEY (STA-789), once a legend row above the canvas, now a compact panel inside the
 * canvas frame, folded behind `⋯ › Key` until there is more than Blocks to explain.
 *
 * It lists only what is on the canvas: the edge kinds present, Behind its source when an edge
 * is, May be behind (a dashed pill) when a source has a draft past a line, then Done, Planned and Outside this feature (or milestone, or task) when such nodes are,
 * and one sentence on what pointing does. `EdgeLegend` keeps its old inline shape for callers
 * that have not moved to the Key; `GraphKey` is the panel.
 *
 * The edge HOVER PILL lives here too, because it speaks the Key's vocabulary: pointing at an
 * arrow says what it means (`STA-231 blocks STA-232`) at the arrow's midpoint.
 */
import type { ReactNode } from "react";
import { CircleQuestionMark, X } from "lucide-react";
import { isResolvedStatus } from "@/lib/settings";
import type { GraphEdgeKind } from "@/lib/types";
import type { CanvasLink } from "./graph-canvas";
import type { CanvasNode } from "./graph-clusters";
import type { GraphEdgeHoverInfo } from "./graph-contract";

/** The Key's word for each edge kind, in the order the Key lists them. */
export const EDGE_KIND_LABELS: ReadonlyArray<{ kind: GraphEdgeKind; label: string }> = [
  { kind: "blocks", label: "Blocks" },
  { kind: "contract", label: "Contract" },
  { kind: "verified", label: "Verified with" },
  { kind: "affects", label: "May affect" },
];

/** The verb an arrow of each kind says, read from its source to its target. */
export const EDGE_KIND_VERBS: Readonly<Record<GraphEdgeKind, string>> = {
  blocks: "blocks",
  contract: "has a contract with",
  verified: "is verified with",
  affects: "may affect",
};

/** What is on the canvas, for the Key: the kinds, and whether anything is behind, planned, outside or done. */
export interface LegendFacts {
  kinds: ReadonlySet<GraphEdgeKind>;
  behind: boolean;
  /** A line whose source has a draft past it: May be behind, a dashed neutral pill. */
  mayBeBehind?: boolean;
  planned: boolean;
  outside: boolean;
  /** Finished work drawn settled. Optional for callers that predate it. */
  done?: boolean;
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
    done: tasks.some((task) => isResolvedStatus(task.status)),
  };
}

/** True when the Key has more than plain Blocks to explain: it opens by itself only then. */
export function keyHasExtra(facts: LegendFacts): boolean {
  return [...facts.kinds].some((kind) => kind !== "blocks") || facts.behind || facts.planned || facts.outside;
}

function Swatch({ kind, behind = false }: { kind: GraphEdgeKind; behind?: boolean }) {
  return (
    <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden className="overflow-visible">
      <line x1="0" y1="4" x2="15" y2="4" className={`staple-graph-swatch kind-${kind}${behind ? " behind" : ""}`} />
      <path d="M22 4 L15 0.5 L15 7.5 Z" className={`staple-graph-swatch-head${behind ? " behind" : ""}`} />
    </svg>
  );
}

/** The Key's rows: only what is drawn. Shared by the panel and the inline legend. */
function KeyRows({ facts, outsideOf }: { facts: LegendFacts; outsideOf: string }) {
  const kinds = EDGE_KIND_LABELS.filter((entry) => facts.kinds.has(entry.kind));
  return (
    <>
      {kinds.map((entry) => (
        <li key={entry.kind} data-legend-kind={entry.kind}>
          <Swatch kind={entry.kind} />
          {entry.label}
        </li>
      ))}
      {facts.behind ? (
        <li className="text-[var(--plain-tight-fg)]" data-legend-kind="behind">
          <Swatch kind="blocks" behind />
          Behind its source
        </li>
      ) : null}
      {facts.mayBeBehind ? (
        <li data-legend-kind="may-be-behind">
          <span aria-hidden className="rev" data-state="may_be_behind">draft</span>
          May be behind
          <span className="text-text-tertiary">a draft, not released</span>
        </li>
      ) : null}
      {facts.done ? (
        <li data-legend-kind="done">
          <i aria-hidden className="staple-key-chip" data-chip="done" />
          Done
        </li>
      ) : null}
      {facts.planned ? (
        <li data-legend-kind="planned">
          <i aria-hidden className="staple-key-chip" data-chip="planned" />
          Planned
        </li>
      ) : null}
      {facts.outside ? (
        <li data-legend-kind="outside">
          <i aria-hidden className="staple-key-chip" data-chip="outside" />
          Outside {outsideOf}
        </li>
      ) : null}
    </>
  );
}

/** What pointing does, in one sentence: the Key's last line, on a pointer that can hover. */
export const KEY_HINT = "Hover a task to trace its upstream and downstream chain. Click to keep it.";

/**
 * The Key, as a panel on the stage's bottom left, with its close button; closed, a small Key
 * button in its place reopens it.
 */
export function GraphKey({
  facts,
  outsideOf,
  open,
  onToggle,
}: {
  facts: LegendFacts;
  /** What "outside" is outside of: "this feature", "this milestone", "this task". */
  outsideOf: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <CanvasKey open={open} onToggle={onToggle}>
      <ul aria-label="Legend">
        <KeyRows facts={facts} outsideOf={outsideOf} />
      </ul>
      <p className="staple-key-hint m-0 pointer-coarse:hidden" data-graph-hint="pointer">
        {KEY_HINT}
      </p>
    </CanvasKey>
  );
}

export function CanvasKey({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  if (!open) {
    return (
      <button type="button" className="staple-graph-float staple-graph-chrome staple-graph-key-toggle" onClick={onToggle} aria-expanded={false} data-graph-key-toggle="">
        <CircleQuestionMark className="size-[15px]" aria-hidden />
        Key
      </button>
    );
  }
  return (
    <section className="staple-graph-float staple-graph-chrome staple-graph-key" aria-label="Key" data-graph-legend="grammar" data-graph-key="">
      <button type="button" className="staple-key-close" aria-label="Hide key" title="Hide key" onClick={onToggle}>
        <X className="size-3.5" aria-hidden />
      </button>
      {children}
    </section>
  );
}

/**
 * The Key drawn inline, for a caller that still has a legend row (and the tests that describe
 * one). The same rows as the panel.
 */
export function EdgeLegend({
  facts,
  outsideOf,
  sentence,
}: {
  facts: LegendFacts;
  outsideOf: string;
  /** The first line, when the legend has one. */
  sentence?: string;
}) {
  return (
    <div className="staple-graph-chrome flex min-w-0 flex-col gap-1.5 px-1 py-2" data-graph-legend="grammar">
      {sentence ? <p className="text-body text-foreground">{sentence}</p> : null}
      <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-text-secondary [&>li]:flex [&>li]:items-center [&>li]:gap-1.5">
        <KeyRows facts={facts} outsideOf={outsideOf} />
        <li className="text-text-tertiary pointer-coarse:hidden" data-graph-hint="pointer">
          {KEY_HINT}
        </li>
      </ul>
    </div>
  );
}

/**
 * The pointed-at arrow's meaning at its midpoint: `STA-231 blocks STA-232`, with `×3` or
 * `through hidden work` when the arrow stands for several or bridges hidden ones. Positioned in
 * the canvas frame's coordinates (`info.x`, `info.y`); it never takes the pointer.
 */
export function EdgeHoverPill({ info }: { info: GraphEdgeHoverInfo }) {
  const verb = EDGE_KIND_VERBS[info.kind] ?? "blocks";
  return (
    <div className="staple-graph-edge-pill staple-graph-chrome" style={{ left: info.x, top: info.y }} role="status" aria-label={info.label} data-graph-edge-pill={info.id}>
      <span className="staple-pill-id">{info.sourceId}</span>
      <em>{verb}</em>
      <span className="staple-pill-id">{info.targetId}</span>
      {info.count && info.count > 1 ? <span className="staple-pill-note">×{info.count}</span> : null}
      {info.throughHidden ? <span className="staple-pill-note">through hidden work</span> : null}
      {info.behind ? <span className="staple-pill-note text-[var(--plain-tight-fg)]">behind its source</span> : null}
    </div>
  );
}
