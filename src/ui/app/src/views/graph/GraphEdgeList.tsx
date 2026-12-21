/**
 * THE GRAPH AS A LIST: the canvas's text alternative (design/web-ui.md, Graph).
 *
 * The List button in every graph toolbar swaps the canvas for this: the same arrows as rows,
 * "APP-6 waits on APP-4, blocks", with the edge's kind as a word and each end a button that opens
 * it. What the canvas draws without an arrow is listed after, so nothing on the canvas is missing
 * from the list. It reads what the canvas drew (after folding, filtering and hiding done work),
 * so the two always agree.
 */
import type { ReactNode } from "react";
import type { GraphEdgeKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { CanvasLink } from "./graph-canvas";
import type { CanvasNode } from "./graph-clusters";
import { plannedKey } from "./TaskNode";

/** How a row says what the arrow holds, in words. */
const KIND_WORDS: Record<GraphEdgeKind, { verb: string; word: string }> = {
  blocks: { verb: "waits on", word: "blocks" },
  contract: { verb: "waits on", word: "contract" },
  verified: { verb: "is verified with", word: "verified with" },
  affects: { verb: "may be affected by", word: "may affect" },
};

export interface ListEnd {
  workspace: string;
  /** The canvas id: what the canvas's lookup and the open callback take. */
  id: string;
  /** What the row prints: an identifier, a planned row's key, an epic's identifier. */
  label: string;
  title: string;
  /** "planned", "outside", "done": said in the row, never only shown. */
  notes: string[];
}

/** One canvas box, as a row names it. */
export function listEnd(node: CanvasNode, resolved: (status: string) => boolean): ListEnd {
  if (node.kind === "task") {
    const task = node.task;
    const notes = [
      ...(task.planned ? [`planned${task.estimate ? `, ${task.estimate}` : ""}`] : []),
      ...(task.outside ? ["outside"] : []),
      ...(!task.planned && resolved(task.status) ? ["done"] : []),
    ];
    return { id: node.id, workspace: task.workspace, label: task.planned ? plannedKey(task) : task.id, title: task.title, notes };
  }
  return {
    id: node.id,
    workspace: node.epic.workspace,
    label: node.epic.id,
    title: node.epic.title,
    notes: [`${node.epic.resolved} of ${node.epic.total} done`],
  };
}

export interface EdgeRow {
  key: string;
  waiting: ListEnd;
  on: ListEnd;
  /** "waits on". */
  verb: string;
  /** What follows the far end: the kind as a word, then what the arrow passes over or is behind. */
  tail: string;
  /** The sentence a screen reader hears, and the row's name. */
  sentence: string;
}

/** The rows, in canvas order: "to waits on from, kind", with what the arrow passes over or is behind. */
export function edgeRows(nodes: readonly CanvasNode[], links: readonly CanvasLink[], resolved: (status: string) => boolean): { rows: EdgeRow[]; unlinked: ListEnd[] } {
  const ends = new Map(nodes.map((node) => [node.id, listEnd(node, resolved)]));
  const rows: EdgeRow[] = [];
  const linked = new Set<string>();
  links.forEach((link, index) => {
    const waiting = ends.get(link.to);
    const on = ends.get(link.from);
    if (!waiting || !on) return;
    linked.add(link.to);
    linked.add(link.from);
    const words = KIND_WORDS[link.kind ?? "blocks"];
    const extra = [
      ...(link.count > 1 && !link.derived ? [`${link.count} dependencies`] : []),
      ...(link.derived ? ["through hidden work"] : []),
      ...(link.behind ? [`behind its source, ${link.behind.at} → ${link.behind.source}`] : []),
    ];
    const tail = [words.word, ...extra].join(", ");
    rows.push({ key: `${link.from}->${link.to}#${index}`, waiting, on, verb: words.verb, tail, sentence: `${waiting.label} ${words.verb} ${on.label}, ${tail}` });
  });
  const unlinked = nodes.filter((node) => !linked.has(node.id) && node.kind !== "container").map((node) => ends.get(node.id)!);
  return { rows, unlinked };
}

export function End({
  end,
  onOpen,
  localWorkspace,
  stacked = false,
}: {
  end: ListEnd;
  localWorkspace?: string;
  onOpen: (id: string) => void;
  /** Two-end rows can wrap on phones: reserve real 44px layout height with centered text instead of overhanging reach. */
  stacked?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={!!localWorkspace && end.workspace !== localWorkspace}
      onClick={() => onOpen(end.id)}
      title={end.title}
      className={cn(
        "focus-ring inline-flex min-w-0 max-w-full items-baseline gap-1.5 rounded-md px-1 text-left enabled:hover:bg-surface-hover",
        stacked
          ? "pointer-coarse:min-h-11 pointer-coarse:items-center"
          : "pointer-coarse:relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-3 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
      )}
    >
      <span className="shrink-0 font-mono text-[11px] text-text-secondary">{end.label}</span>
      <span className="truncate text-body text-foreground">{end.title}</span>
      {end.notes.length > 0 ? <span className="shrink-0 text-caption text-text-tertiary">{end.notes.join(" · ")}</span> : null}
    </button>
  );
}

export function GraphEdgeList({
  nodes,
  links,
  resolved,
  onOpen,
  localWorkspace,
  footer,
  className,
}: {
  nodes: readonly CanvasNode[];
  links: readonly CanvasLink[];
  resolved: (status: string) => boolean;
  onOpen: (id: string) => void;
  localWorkspace?: string;
  footer?: ReactNode;
  className?: string;
}) {
  const { rows, unlinked } = edgeRows(nodes, links, resolved);
  return (
    <div className={cn("min-h-0 w-full flex-1 overflow-auto rounded-lg border bg-card", className)} data-graph-list="" data-testid="graph-list">
      {rows.length === 0 && unlinked.length === 0 && !footer ? (
        <p className="px-3 py-4 text-body text-text-secondary">Nothing is drawn here.</p>
      ) : null}
      {rows.length > 0 ? (
        <ul aria-label="Dependencies" className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.key} data-edge-row title={row.sentence} className="flex min-h-11 flex-wrap items-center gap-x-1.5 gap-y-0.5 px-3 py-1.5">
              <End end={row.waiting} onOpen={onOpen} localWorkspace={localWorkspace} stacked />
              <span className="text-caption text-text-tertiary">{row.verb}</span>
              <End end={row.on} onOpen={onOpen} localWorkspace={localWorkspace} stacked />
              <span className="text-caption text-text-tertiary">{row.tail}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {unlinked.length > 0 ? (
        <section aria-label="Not linked" className="border-t border-border first:border-t-0">
          <h3 className="px-3 pt-2.5 pb-1 text-caption font-medium text-text-tertiary">Not linked</h3>
          <ul className="pb-1.5">
            {unlinked.map((end) => (
              <li key={end.id} className="flex min-h-11 items-center px-3">
                <End end={end} onOpen={onOpen} localWorkspace={localWorkspace} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {footer}
    </div>
  );
}
