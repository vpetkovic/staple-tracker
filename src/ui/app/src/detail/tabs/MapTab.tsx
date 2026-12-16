/**
 * A FEATURE'S OR A MILESTONE'S MAP (design/web-ui.md, Graph; DESIGN-SPEC §6.3, §6.6), the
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
import { useCallback, useMemo } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { getScopedGraph } from "@/lib/api";
import type { ScopedGraph } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { GraphCanvas, type GraphScope } from "@/views/graph/GraphCanvas";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { useSession } from "@/lib/session";
import { hasNoNumber } from "../plan-record";
import type { TabProps } from "./registry";
import "@/styles/graph.css";

const NO_HIDDEN: ReadonlySet<string> = new Set();

/** The ref a record's graph is asked for by: its number, or an unnumbered idea's id. */
export function mapRootOf(detail: TabProps["detail"]): string {
  return hasNoNumber(detail.issue) ? detail.issue.id : detail.issue.identifier;
}

function MapCanvas({ graph }: { graph: ScopedGraph }) {
  const scope = useMemo<GraphScope>(
    () => ({ kind: graph.scope.kind === "milestone" ? "milestone" : "feature", root: graph.scope.root }),
    [graph.scope.kind, graph.scope.root],
  );
  return <GraphCanvas graph={graph} hiddenByFilter={NO_HIDDEN} scope={scope} grammar="unified" />;
}

export function MapTab({ detail, workspace, onAuthError }: TabProps) {
  const session = useSession();
  const root = mapRootOf(detail);
  const load = useCallback((signal?: AbortSignal) => getScopedGraph({ root, ws: workspace || undefined }, signal), [root, workspace]);
  const resource = useResource<ScopedGraph>(load, [root, workspace, session.version], onAuthError);

  return (
    <div className="staple-map-canvas tab-fade-in flex w-full flex-col gap-1" data-graph-scope={resource.data?.scope.kind ?? "loading"}>
      {resource.error ? (
        <ErrorState error={resource.error} />
      ) : resource.data === undefined ? (
        <LoadingState rows={3} />
      ) : (
        // Keyed on the record: another record is another picture with its own arrangement.
        <ReactFlowProvider key={`${workspace}:${root}`}>
          <MapCanvas graph={resource.data} />
        </ReactFlowProvider>
      )}
    </div>
  );
}
