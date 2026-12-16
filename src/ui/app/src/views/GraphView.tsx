/**
 * The Graph page (Tasks › Graph while the unified workflow is on): the whole graph, scoped to the
 * workspace the switcher names, with the global filter turned into the canvas's terms. The
 * canvas itself is views/graph/GraphCanvas.tsx, the one graph component every Map draws with.
 */
import { useCallback, useMemo } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { getGraph } from "@/lib/api";
import type { AuthError } from "@/lib/api";
import { applyFilterDimensions } from "@/lib/filter-dimensions";
import { useSession } from "@/lib/session";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useResource } from "@/lib/useStaple";
import { GraphCanvas } from "./graph/GraphCanvas";
import { scopeGraph } from "./graph/graph-scope";
import { ViewState } from "./ViewChrome";

export function GraphView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  // Tasks › Graph draws the unified workflow's grammar while the experiment is on; off, as it always did.
  const unified = useUnifiedWorkflow();
  const load = useCallback(() => getGraph(), []);
  const loaded = useResource(load, [session.version], onAuthError);
  // The hub answers with every workspace's graph; a chosen workspace sees its own (graph-scope.ts).
  const scopedData = useMemo(
    () => (loaded.data && session.mode === "hub" ? scopeGraph(loaded.data, session.ws) : loaded.data),
    [loaded.data, session.mode, session.ws],
  );
  // The filter is decided from the issue list (`hiddenByFilter` below), so the graph waits for
  // it too: drawn before it, the canvas would show what the filter hides, then take it away.
  const issuesSettled = session.issues.data !== undefined || session.issues.error !== undefined;
  const resource = useMemo(() => ({ ...loaded, data: issuesSettled ? scopedData : undefined }), [loaded, scopedData, issuesSettled]);

  /**
   * The global filter, translated into graph terms — V4 (STA-89).
   *
   * `/api/graph` carries id, workspace, title, status and parent. It does not carry
   * assignee, priority or labels, so the filter cannot be evaluated against a node. It
   * CAN be evaluated against the issue the node stands for, and the node id IS the
   * identifier, so the join is exact: run the same `applyFilterDimensions` the tree runs, and
   * hide the nodes whose issue did not survive.
   *
   * TWO DELIBERATE CHOICES IN HERE:
   *
   *   `showDone: true` — resolved work is excluded from THIS set and left to `doneMode`,
   *     which hides it *and bridges the edges through it*. Hiding a finished ticket that
   *     three others hang off would otherwise strand them.
   *
   *   A node with no matching issue is KEPT. In hub mode the graph reaches across
   *     workspace files that this fetch may not have loaded, and "I have no record of
   *     this ticket" is not evidence that it fails the filter. Showing something the
   *     filter might have excluded is a recoverable error; hiding work on a guess is not.
   */
  const hiddenByFilter = useMemo(() => {
    const rows = session.issues.data;
    const graph = resource.data;
    if (!rows || !graph || rows.length === 0) return new Set<string>();
    const known = new Set(rows.map((row) => row.issue.identifier));
    const survives = new Set(
      applyFilterDimensions(rows, { ...session.filters, showDone: true }, session.filterContext).map((row) => row.issue.identifier),
    );
    return new Set(
      graph.nodes
        .filter((node) => known.has(node.id) && !survives.has(node.id))
        .map((node) => node.id),
    );
  }, [session.issues.data, session.filters, resource.data]);

  return (
    // A column that fills the shell's content box: toolbar at its natural height, canvas
    // taking the rest. Unlike the tree, this view is INSET rather than full-bleed — a
    // canvas is a single object you look at, not a list that runs to the edge of the
    // window, and the border is what says where the coordinate space stops.
    <div className="empty-host flex h-full flex-col gap-2 px-4 py-3">
      <ViewState resource={resource} staleClassName="-mx-4 -mt-3">
        {(graph) => (
          // Keyed by scope: switching hub/workspace or the ws filter is a different
          // picture with a different saved arrangement, and remounting is the honest way
          // to reset the viewport and the position state together.
          <ReactFlowProvider key={`${session.mode}:${session.ws}`}>
            <GraphCanvas graph={graph} hiddenByFilter={hiddenByFilter} grammar={unified ? "unified" : "legacy"} />
          </ReactFlowProvider>
        )}
      </ViewState>
    </div>
  );
}
