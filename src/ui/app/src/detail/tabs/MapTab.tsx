/**
 * A FEATURE'S OR A MILESTONE'S MAP (design/web-ui.md, Graph), the
 * unified workflow's tab: the record's graph from `/api/graph?root=`, drawn by the one graph
 * component (views/graph/GraphCanvas.tsx) in its grammar.
 *
 * A feature's Map has its sub-features as boxes, its tickets as nodes, the planned rows of its
 * plans that are not tickets yet as planned nodes, and what outside it blocks it or waits on it
 * as dimmed outside nodes; before work starts it is the breakdown, so the shape of the work shows
 * before the tickets exist. A milestone's Map is its members and their work. Registered only
 * while the experiment is on (`tabs/registry.ts`); the record page that hosts it belongs to the
 * page itself.
 */
import { labEnabled } from "@/lib/labs";
import { openRelate } from "@/lib/shell-events";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { getScopedGraph } from "@/lib/api";
import type { ScopedGraph } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { GraphCanvas, GraphPending, type GraphScope } from "@/views/graph/GraphCanvas";
import { StaleLine } from "@/components/plain/States";
import { useSession } from "@/lib/session";
import { hasNoNumber } from "../plan-record";
import { checkpointLines, memberFacts, milestoneDisclosure, lookupIn } from "../record/milestone-model";
import { statusCategory } from "@/lib/settings";
import { dayLabel } from "@/views/plan/plan-model";
import type { CanvasLanes } from "@/views/graph/graph-lanes";
import { cn } from "@/lib/utils";
import type { TabProps } from "./registry";
import "@/styles/graph.css";

const NO_HIDDEN: ReadonlySet<string> = new Set();

/** The ref a record's graph is asked for by: its number, or an unnumbered idea's id. */
export function mapRootOf(detail: TabProps["detail"]): string {
  return hasNoNumber(detail.issue) ? detail.issue.id : detail.issue.identifier;
}

/**
 * A coordinated milestone's lanes (DESIGN-SPEC §6.6): one per stream once it has two or more, and
 * the Checkpoints column once a "verified with" edge ends on a checkpoint. Null for every other
 * record, and for a simple milestone: its Map is drawn as it always was.
 */
export function milestoneLanes(detail: TabProps["detail"], rows: Parameters<typeof lookupIn>[0]): CanvasLanes | null {
  const view = detail.issue.kind === "milestone" ? detail.milestonePlan : null;
  if (!view) return null;
  const disclosure = milestoneDisclosure(view, detail.workspace);
  if (!disclosure.shows.streams && !disclosure.shows.checkpointsColumn) return null;
  const members = memberFacts(view, detail.workspace, lookupIn(rows), statusCategory);
  return {
    lanes: disclosure.shows.streams ? disclosure.streams.map((stream) => ({ id: stream.id, label: stream.name, sub: stream.from, members: stream.members })) : [],
    checkpoints: checkpointLines(view, disclosure, members, (iso) => dayLabel(iso.slice(0, 10), false)).map((line) => ({ position: line.position, text: line.text, status: line.status })),
    checkpointEdges: disclosure.checkpointEdges,
  };
}

export function MapTab({ detail, workspace, onAuthError }: TabProps) {
  const session = useSession();
  const root = mapRootOf(detail);
  const load = useCallback((signal?: AbortSignal) => getScopedGraph({ root, ws: workspace || undefined }, signal), [root, workspace]);
  const resource = useResource<ScopedGraph>(load, [root, workspace, session.version], onAuthError);
  const laned = useMemo(() => milestoneLanes(detail, session.issues.data), [detail, session.issues.data]);
  // Lanes: Streams or None, for a milestone that has streams.
  const [byStream, setByStream] = useState(true);
  const lanes = laned && !byStream ? (laned.checkpointEdges.length > 0 ? { ...laned, lanes: [] } : null) : laned;

  const scope: GraphScope = { kind: detail.issue.kind === "milestone" ? "milestone" : "feature", root };
  const title = resource.data?.scope.title ?? detail.issue.title;
  const relateSlot = labEnabled(session.labs, "coordination", workspace) ? (
    <Button variant="outline" size="sm" onClick={() => openRelate({ workspace: detail.workspace, ref: detail.issue.id })}><Plus aria-hidden />Relate</Button>
  ) : undefined;
  const lanesSlot = laned && laned.lanes.length > 0 ? (
    <div role="group" aria-label="Lanes" className="flex items-center gap-1.5 text-label text-text-tertiary" data-map-lanes={byStream ? "streams" : "none"}>
      Lanes
      {(["streams", "none"] as const).map((choice) => (
        <button
          key={choice}
          type="button"
          aria-pressed={(choice === "streams") === byStream}
          onClick={() => setByStream(choice === "streams")}
          className={cn("focus-ring relative h-6 rounded-md border px-2 text-label pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[10px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']", (choice === "streams") === byStream ? "bg-segment-thumb text-foreground" : "border-transparent text-text-secondary")}
        >
          {choice === "streams" ? "Streams" : "None"}
        </button>
      ))}
    </div>
  ) : undefined;
  return (
    <div className="staple-map-canvas tab-fade-in flex w-full flex-col" data-graph-scope={scope.kind}>
      {resource.data && resource.error && <StaleLine message={resource.error.message} />}
      <ReactFlowProvider key={`${workspace}:${root}`}>
        {resource.data ? (
          <GraphCanvas graph={resource.data} hiddenByFilter={NO_HIDDEN} scope={{ ...scope, root: resource.data.scope.root }}
            grammar="unified" lanes={lanes} fullscreenTitle={title} relateSlot={relateSlot} lanesSlot={lanesSlot} />
        ) : (
          <GraphPending scope={scope} fullscreenTitle={title} relateSlot={relateSlot} error={resource.error} retry={resource.reload} />
        )}
      </ReactFlowProvider>
    </div>
  );
}
