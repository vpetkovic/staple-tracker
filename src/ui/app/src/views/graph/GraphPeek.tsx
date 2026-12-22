/**
 * The selected ticket, on the canvas (STA-789): a click selects, and the selection is shown
 * here rather than in a drawer over half the graph. Enter, a double click or Open task opens it.
 *
 * Three shapes of one card, by where the canvas is:
 *
 *   peek       a desk or tablet canvas: a floating card at the stage's top right with the
 *              status, number, title, three facts and Open task.
 *   inspector  full screen on a desk: a 344px panel docked beside the stage, adding the
 *              Waits on and Waiting on this lists, whose rows walk the graph.
 *   sheet      a phone, inline or full screen: a sheet over the bottom of the canvas, its lists
 *              behind one toggle so the graph above it stays in view.
 *
 * Markup only: the data arrives by props (`GraphPeekProps`), and the canvas decides which
 * variant, where it sits and what Esc does.
 */
import { ArrowUpRight, ChevronDown, X } from "lucide-react";
import { useState } from "react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { isResolvedStatus, statusLabel } from "@/lib/settings";
import type { GraphPeekProps, GraphRelationItem, GraphSelectionInfo } from "./graph-contract";

interface PeekFact {
  key: string;
  value: string;
  of?: string;
  label: string;
  warn?: boolean;
}

/**
 * What the third fact can be read from. `chain` (everything upstream and downstream of it,
 * transitively) is read when the canvas supplies it on the selection; it is not part of the
 * shared contract yet, so it is optional here and the card does without it.
 */
type PeekFactSource = Pick<GraphSelectionInfo, "waitsOn" | "waitingOn" | "isEpic" | "progress" | "estimate"> & { chain?: number | null };

/**
 * The three numbers that matter, in order: what is still in its way, what waits on it, and then
 * the most telling third: how far along it is (an epic's progress), how big it is (its
 * estimate), or how much hangs on it (the size of its chain). Exported for tests.
 */
export function peekFacts(selection: PeekFactSource): PeekFact[] {
  const open = selection.waitsOn.filter((item) => !isResolvedStatus(item.status)).length;
  const facts: PeekFact[] = [
    { key: "blockers", value: String(open), of: selection.waitsOn.length > 0 ? `of ${selection.waitsOn.length}` : undefined, label: open === 1 ? "blocker open" : "blockers open", warn: open > 0 },
    { key: "waiting", value: String(selection.waitingOn.length), label: "wait on this" },
  ];
  if (selection.progress && selection.progress.total > 0) {
    facts.push({ key: "progress", value: `${selection.progress.done}/${selection.progress.total}`, label: "done" });
  } else if (selection.estimate) {
    facts.push({ key: "estimate", value: selection.estimate, label: "estimate" });
  } else if (typeof selection.chain === "number" && selection.chain > 0) {
    facts.push({ key: "chain", value: String(selection.chain), label: "in its chain" });
  }
  return facts;
}

export function GraphPeek(props: GraphPeekProps) {
  // A new selection is a new card: the sheet's lists start folded again.
  return <PeekCard key={props.selection.nodeId} {...props} />;
}

function PeekCard({ selection, variant, onOpenTask, onSelectNode, onClose }: GraphPeekProps) {
  const [listsOpen, setListsOpen] = useState(false);
  const noun = selection.isEpic ? "epic" : "task";
  const number = selection.showWorkspace ? `${selection.workspace} · ${selection.id}` : selection.id;
  const showLists = variant === "inspector" || (variant === "sheet" && listsOpen);
  const listsId = `staple-peek-lists-${selection.nodeId.replace(/[^A-Za-z0-9_-]/g, "-")}`;

  return (
    <aside
      className="staple-graph-float staple-graph-chrome staple-graph-peek"
      data-variant={variant}
      data-graph-peek={selection.id}
      aria-label={`Selected ${noun} ${selection.id}`}
    >
      {variant === "sheet" ? <div className="staple-peek-handle" aria-hidden /> : null}
      <div className="staple-peek-r1">
        <StatusIcon status={selection.status} className="size-[13px] shrink-0" />
        <span className="min-w-0 truncate">{number}</span>
        <span className="staple-peek-status">{statusLabel(selection.status)}</span>
        {selection.outside ? <span className="staple-node-tag ml-0">outside</span> : null}
        {selection.planned ? <span className="staple-node-tag ml-0">planned</span> : null}
        <button type="button" className="staple-peek-close" aria-label="Clear selection" title="Close (Esc)" onClick={onClose}>
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      <h2 className="staple-peek-title">{selection.title}</h2>
      {selection.epicId ? (
        <div className="staple-peek-in">
          in <span className="font-mono text-[11px]">{selection.epicId}</span> {selection.epicTitle ?? ""}
        </div>
      ) : null}

      <dl className="staple-peek-facts">
        {peekFacts(selection).map((fact) => (
          <div key={fact.key} className="staple-peek-fact" data-peek-fact={fact.key}>
            <dt>{fact.label}</dt>
            <dd data-warn={fact.warn ? "" : undefined}>
              {fact.value}
              {fact.of ? <small> {fact.of}</small> : null}
            </dd>
          </div>
        ))}
      </dl>

      {variant === "inspector" ? <OpenButton noun={noun} onOpen={() => onOpenTask(selection.id)} /> : null}

      {showLists ? (
        <div className="staple-peek-lists" id={listsId} data-peek-lists="">
          <RelationList title="Waits on" items={selection.waitsOn} empty="Nothing. It can start." onSelectNode={onSelectNode} onOpenTask={onOpenTask} showWorkspace={selection.showWorkspace} />
          <RelationList title="Waiting on this" items={selection.waitingOn} empty="Nothing waits on it." onSelectNode={onSelectNode} onOpenTask={onOpenTask} showWorkspace={selection.showWorkspace} />
        </div>
      ) : null}

      {variant === "inspector" ? null : (
        <div className="staple-peek-acts">
          <OpenButton noun={noun} onOpen={() => onOpenTask(selection.id)} />
          {variant === "sheet" ? (
            <button type="button" className="staple-peek-more" aria-expanded={listsOpen} aria-controls={listsId} onClick={() => setListsOpen((open) => !open)}>
              Links
              <ChevronDown aria-hidden />
            </button>
          ) : null}
        </div>
      )}
    </aside>
  );
}

function OpenButton({ noun, onOpen }: { noun: string; onOpen: () => void }) {
  return (
    <button type="button" className="staple-peek-open" aria-keyshortcuts="Enter" onClick={onOpen} data-peek-open="">
      Open {noun}
      <kbd aria-hidden className="pointer-coarse:hidden">
        ↵
      </kbd>
    </button>
  );
}

/**
 * Upstream or downstream, one row per ticket. A row on the canvas selects it there, so the
 * inspector walks the graph; a row that is not drawn opens the ticket instead, and says so.
 */
function RelationList({
  title,
  items,
  empty,
  onSelectNode,
  onOpenTask,
  showWorkspace,
}: {
  title: string;
  items: readonly GraphRelationItem[];
  empty: string;
  onSelectNode: (nodeId: string) => void;
  onOpenTask: (id: string) => void;
  showWorkspace: boolean;
}) {
  return (
    <section aria-label={title}>
      <h3>
        {title} <span>{items.length}</span>
      </h3>
      {items.length === 0 ? (
        <div className="staple-peek-none">{empty}</div>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={`${item.workspace}:${item.id}`}>
              <button
                type="button"
                className="staple-peek-item"
                data-peek-item={item.id}
                data-off-canvas={item.onCanvas ? undefined : ""}
                title={item.onCanvas ? `Select ${item.id} on the canvas` : `Open ${item.id} (not drawn here)`}
                onClick={() => (item.onCanvas ? onSelectNode(item.nodeId) : onOpenTask(item.id))}
              >
                <StatusIcon status={item.status} className="size-[13px] shrink-0" />
                <span className="staple-peek-item-id">{showWorkspace ? `${item.workspace} · ${item.id}` : item.id}</span>
                <span className="staple-peek-item-title">{item.title}</span>
                {item.behind ? <span className="staple-node-tag text-[var(--plain-tight-fg)]">behind</span> : null}
                {item.outside ? <span className="staple-node-tag">outside</span> : item.planned ? <span className="staple-node-tag">planned</span> : null}
                {item.onCanvas ? null : <ArrowUpRight aria-hidden className="ml-auto size-3.5 shrink-0 text-text-tertiary" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
